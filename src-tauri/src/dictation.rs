//! Offline dictation with Whisper (whisper.cpp), running entirely on this PC.
//!
//! - Listens to the default microphone in the background, so it keeps working
//!   while you use other apps.
//! - Splits speech into phrases on short pauses and transcribes each phrase.
//! - The speech model is downloaded once to the app data folder.
//!
//! Events sent to the page:
//!   dictation-activity { state }   "listening" | "speaking" | "transcribing"
//!   dictation-result   { text }    transcribed text for one phrase
//!   dictation-stopped  { reason }  "user" or an error message
//!   dictation-download { received, total }  model download progress

use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

const MODEL_FILE: &str = "ggml-base.en.bin";
const MODEL_URL: &str =
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin";

const SAMPLE_RATE: usize = 16_000;
/// A phrase ends after this much silence.
const END_SILENCE_MS: usize = 800;
/// Force a transcription if someone talks this long without pausing.
const MAX_PHRASE_SECS: usize = 25;
/// Ignore blips shorter than this (clicks, coughs).
const MIN_SPEECH_MS: usize = 300;
/// Audio kept from just before speech starts, so first syllables aren't cut.
const PREROLL_MS: usize = 300;

#[derive(Default)]
pub struct Dictation {
    running: Mutex<Option<Arc<AtomicBool>>>,
    context: Mutex<Option<Arc<WhisperContext>>>,
    downloading: AtomicBool,
}

pub fn new_state() -> Dictation {
    Dictation::default()
}

#[derive(Clone, Serialize)]
struct TextPayload {
    text: String,
}

#[derive(Clone, Serialize)]
struct StatePayload {
    state: &'static str,
}

#[derive(Clone, Serialize)]
struct StoppedPayload {
    reason: String,
}

#[derive(Clone, Serialize)]
struct DownloadPayload {
    received: u64,
    total: u64,
}

fn model_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No app data folder: {e}"))?
        .join("models");
    Ok(dir.join(MODEL_FILE))
}

#[tauri::command]
pub fn dictation_model_ready(app: AppHandle) -> bool {
    model_path(&app).map(|p| p.is_file()).unwrap_or(false)
}

/// Download the Whisper model (once). Progress goes out as `dictation-download`.
#[tauri::command]
pub async fn dictation_download_model(
    app: AppHandle,
    state: tauri::State<'_, Dictation>,
) -> Result<(), String> {
    let path = model_path(&app)?;
    if path.is_file() {
        return Ok(());
    }
    if state.downloading.swap(true, Ordering::SeqCst) {
        return Err("The speech model is already downloading.".into());
    }
    let result = download(&app, &path).await;
    state.downloading.store(false, Ordering::SeqCst);
    result
}

async fn download(app: &AppHandle, path: &PathBuf) -> Result<(), String> {
    use std::io::Write;
    let dir = path.parent().ok_or("Bad model path")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let part = path.with_extension("bin.part");

    let mut resp = reqwest::get(MODEL_URL)
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Couldn't download the speech model: {e}"))?;
    let total = resp.content_length().unwrap_or(0);
    let mut file =
        std::fs::File::create(&part).map_err(|e| format!("Couldn't save the model: {e}"))?;
    let mut received: u64 = 0;
    let mut last_emit: u64 = 0;
    loop {
        let chunk = resp
            .chunk()
            .await
            .map_err(|e| format!("Download interrupted: {e}"))?;
        let Some(chunk) = chunk else { break };
        file.write_all(&chunk)
            .map_err(|e| format!("Couldn't save the model: {e}"))?;
        received += chunk.len() as u64;
        if received - last_emit > 1_000_000 || received == total {
            last_emit = received;
            let _ = app.emit("dictation-download", DownloadPayload { received, total });
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    if total > 0 && received != total {
        let _ = std::fs::remove_file(&part);
        return Err("Download was incomplete. Try again.".into());
    }
    std::fs::rename(&part, path).map_err(|e| format!("Couldn't save the model: {e}"))?;
    Ok(())
}

/// Start listening. Errors with "model-missing" if the model isn't downloaded.
#[tauri::command(async)]
pub fn dictation_start(app: AppHandle, state: tauri::State<'_, Dictation>) -> Result<(), String> {
    let mut running = state.running.lock().unwrap_or_else(|e| e.into_inner());
    if running.is_some() {
        return Ok(());
    }

    // Load the model once and keep it in memory for the session.
    let ctx = {
        let mut slot = state.context.lock().unwrap_or_else(|e| e.into_inner());
        match slot.as_ref() {
            Some(ctx) => ctx.clone(),
            None => {
                let path = model_path(&app)?;
                if !path.is_file() {
                    return Err("model-missing".into());
                }
                whisper_rs::install_logging_hooks();
                let ctx = WhisperContext::new_with_params(&path, WhisperContextParameters::default())
                    .map_err(|e| format!("Couldn't load the speech model: {e}"))?;
                let ctx = Arc::new(ctx);
                *slot = Some(ctx.clone());
                ctx
            }
        }
    };

    let stop = Arc::new(AtomicBool::new(false));
    // The audio thread reports whether the microphone opened.
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let stop_t = stop.clone();
    let app_t = app.clone();
    std::thread::Builder::new()
        .name("dictation".into())
        .spawn(move || {
            let reason = match listen(&app_t, &ctx, &stop_t, ready_tx) {
                Ok(()) => "user".to_string(),
                Err(e) => e,
            };
            let _ = app_t.emit("dictation-stopped", StoppedPayload { reason });
            // Clear our slot so Start works again after an error.
            if let Some(state) = app_t.try_state::<Dictation>() {
                let mut r = state.running.lock().unwrap_or_else(|e| e.into_inner());
                if r.as_ref().is_some_and(|s| Arc::ptr_eq(s, &stop_t)) {
                    *r = None;
                }
            }
        })
        .map_err(|e| format!("Couldn't start dictation: {e}"))?;

    match ready_rx.recv_timeout(Duration::from_secs(10)) {
        Ok(Ok(())) => {
            *running = Some(stop);
            Ok(())
        }
        Ok(Err(e)) => Err(e),
        Err(_) => {
            stop.store(true, Ordering::SeqCst);
            Err("The microphone didn't start in time.".into())
        }
    }
}

#[tauri::command]
pub fn dictation_stop(state: tauri::State<'_, Dictation>) {
    if let Some(stop) = state
        .running
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
    {
        stop.store(true, Ordering::SeqCst);
    }
}

/// Mic capture → phrase detection → Whisper. Runs until `stop` is set.
fn listen(
    app: &AppHandle,
    ctx: &WhisperContext,
    stop: &AtomicBool,
    ready: mpsc::Sender<Result<(), String>>,
) -> Result<(), String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

    let fail = |msg: String| {
        let _ = ready.send(Err(msg.clone()));
        msg
    };

    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| fail("No microphone found. Check Windows sound settings.".into()))?;
    let supported = device
        .default_input_config()
        .map_err(|e| fail(format!("Couldn't open the microphone: {e}")))?;
    let sample_format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let channels = config.channels as usize;
    let in_rate = config.sample_rate as usize;

    // Audio callback → mono f32 chunks
    let (tx, rx) = mpsc::channel::<Vec<f32>>();
    let err_fn = |e| eprintln!("microphone error: {e}");
    macro_rules! build {
        ($t:ty, $conv:expr) => {{
            let tx = tx.clone();
            device.build_input_stream(
                config.clone(),
                move |data: &[$t], _: &cpal::InputCallbackInfo| {
                    let mono: Vec<f32> = data
                        .chunks(channels.max(1))
                        .map(|frame| {
                            frame.iter().map(|&s| $conv(s)).sum::<f32>() / frame.len() as f32
                        })
                        .collect();
                    let _ = tx.send(mono);
                },
                err_fn,
                None,
            )
        }};
    }
    let stream = match sample_format {
        cpal::SampleFormat::F32 => build!(f32, |s: f32| s),
        cpal::SampleFormat::I16 => build!(i16, |s: i16| s as f32 / 32768.0),
        cpal::SampleFormat::U16 => build!(u16, |s: u16| (s as f32 - 32768.0) / 32768.0),
        cpal::SampleFormat::I32 => build!(i32, |s: i32| s as f32 / 2_147_483_648.0),
        other => return Err(fail(format!("Unsupported microphone format: {other:?}"))),
    }
    .map_err(|e| fail(format!("Couldn't open the microphone: {e}")))?;
    stream
        .play()
        .map_err(|e| fail(format!("Couldn't start the microphone: {e}")))?;
    let _ = ready.send(Ok(()));
    emit_state(app, "listening");

    let mut whisper = ctx
        .create_state()
        .map_err(|e| format!("Speech model error: {e}"))?;

    let mut resampler = Resampler::new(in_rate, SAMPLE_RATE);
    let mut vad = Vad::new();
    let mut pending: Vec<f32> = Vec::new();

    loop {
        let stopping = stop.load(Ordering::SeqCst);
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(chunk) => pending.extend(resampler.process(&chunk)),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                return Err("The microphone stopped working.".into())
            }
        }

        // Feed 30 ms frames to the phrase detector
        const FRAME: usize = SAMPLE_RATE * 30 / 1000;
        while pending.len() >= FRAME {
            let frame: Vec<f32> = pending.drain(..FRAME).collect();
            match vad.push(&frame) {
                VadEvent::None => {}
                VadEvent::SpeechStarted => emit_state(app, "speaking"),
                VadEvent::Phrase(audio) => transcribe(app, &mut whisper, &audio),
            }
        }

        if stopping {
            // Finish whatever was being said
            drop(stream);
            if let Some(audio) = vad.flush() {
                transcribe(app, &mut whisper, &audio);
            }
            return Ok(());
        }
    }
}

fn emit_state(app: &AppHandle, state: &'static str) {
    let _ = app.emit("dictation-activity", StatePayload { state });
}

fn transcribe(app: &AppHandle, whisper: &mut whisper_rs::WhisperState, audio: &[f32]) {
    emit_state(app, "transcribing");
    let text = run_whisper(whisper, audio);
    if !text.is_empty() {
        let _ = app.emit("dictation-result", TextPayload { text });
    }
    emit_state(app, "listening");
}

/// Transcribe one phrase of 16 kHz mono audio. Returns cleaned text.
fn run_whisper(whisper: &mut whisper_rs::WhisperState, audio: &[f32]) -> String {
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some("en"));
    params.set_n_threads(
        std::thread::available_parallelism()
            .map(|n| n.get().min(8) as i32)
            .unwrap_or(4),
    );
    params.set_no_context(true);
    params.set_no_timestamps(true);
    params.set_single_segment(false);
    params.set_suppress_blank(true);
    params.set_suppress_nst(true);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_special(false);
    params.set_print_timestamps(false);

    // Whisper wants at least ~1s; pad short phrases with silence.
    let mut input = audio.to_vec();
    if input.len() < SAMPLE_RATE + SAMPLE_RATE / 4 {
        input.resize(SAMPLE_RATE + SAMPLE_RATE / 4, 0.0);
    }

    let mut text = String::new();
    if whisper.full(params, &input).is_ok() {
        for i in 0..whisper.full_n_segments() {
            if let Some(seg) = whisper.get_segment(i) {
                if let Ok(s) = seg.to_str_lossy() {
                    text.push_str(&s);
                }
            }
        }
    }
    clean(&text)
}

/// Drop Whisper's non-speech tags ("[BLANK_AUDIO]", "(music)") and the
/// phantom phrases it tends to invent on near-silence.
fn clean(raw: &str) -> String {
    let mut out = String::new();
    let mut depth = 0i32;
    let mut in_stars = false;
    for ch in raw.chars() {
        match ch {
            '[' | '(' => depth += 1,
            ']' | ')' if depth > 0 => depth -= 1,
            '*' => in_stars = !in_stars,
            _ if depth == 0 && !in_stars => out.push(ch),
            _ => {}
        }
    }
    let text = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let bare = text
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_ascii_lowercase();
    const PHANTOMS: &[&str] = &[
        "you",
        "thank you",
        "thanks for watching",
        "thank you for watching",
        "bye",
    ];
    if bare.is_empty() || PHANTOMS.contains(&bare.as_str()) {
        return String::new();
    }
    text
}

/// Linear-interpolation resampler (mic rate → 16 kHz). Plenty for speech.
struct Resampler {
    step: f64,
    pos: f64,
    last: f32,
}

impl Resampler {
    fn new(from: usize, to: usize) -> Self {
        Self {
            step: from as f64 / to as f64,
            pos: 0.0,
            last: 0.0,
        }
    }

    /// `pos` indexes the sequence [last sample of previous chunk, ..input],
    /// where -1 is the previous chunk's last sample.
    fn process(&mut self, input: &[f32]) -> Vec<f32> {
        let n = input.len() as f64;
        let last = self.last;
        let get = |i: isize| if i < 0 { last } else { input[i as usize] };
        let mut out = Vec::with_capacity((n / self.step) as usize + 1);
        while self.pos < n - 1.0 {
            let i = self.pos.floor() as isize;
            let frac = (self.pos - i as f64) as f32;
            let (a, b) = (get(i), get(i + 1));
            out.push(a + (b - a) * frac);
            self.pos += self.step;
        }
        self.pos -= n;
        if let Some(&l) = input.last() {
            self.last = l;
        }
        out
    }
}

enum VadEvent {
    None,
    SpeechStarted,
    Phrase(Vec<f32>),
}

/// Energy-based phrase detector with an adaptive noise floor.
struct Vad {
    noise: f32,
    in_speech: bool,
    speech_frames: usize,
    silence_frames: usize,
    phrase: Vec<f32>,
    preroll: std::collections::VecDeque<f32>,
}

impl Vad {
    const FRAME_MS: usize = 30;

    fn new() -> Self {
        Self {
            noise: 0.005,
            in_speech: false,
            speech_frames: 0,
            silence_frames: 0,
            phrase: Vec::new(),
            preroll: std::collections::VecDeque::new(),
        }
    }

    fn push(&mut self, frame: &[f32]) -> VadEvent {
        let rms = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt();
        let threshold = (self.noise * 3.0).max(0.008);
        let loud = rms > threshold;

        if !self.in_speech {
            // Track background noise only while nobody is talking
            self.noise = self.noise * 0.95 + rms.min(0.05) * 0.05;
            self.preroll.extend(frame.iter().copied());
            let max_pre = SAMPLE_RATE * PREROLL_MS / 1000;
            while self.preroll.len() > max_pre {
                self.preroll.pop_front();
            }
            if loud {
                self.in_speech = true;
                self.speech_frames = 1;
                self.silence_frames = 0;
                self.phrase = self.preroll.drain(..).collect();
                return VadEvent::SpeechStarted;
            }
            return VadEvent::None;
        }

        self.phrase.extend_from_slice(frame);
        if loud {
            self.speech_frames += 1;
            self.silence_frames = 0;
        } else {
            self.silence_frames += 1;
        }

        let too_long = self.phrase.len() >= SAMPLE_RATE * MAX_PHRASE_SECS;
        if self.silence_frames * Self::FRAME_MS >= END_SILENCE_MS || too_long {
            return match self.finish() {
                Some(audio) => VadEvent::Phrase(audio),
                None => VadEvent::None,
            };
        }
        VadEvent::None
    }

    fn finish(&mut self) -> Option<Vec<f32>> {
        self.in_speech = false;
        let enough = self.speech_frames * Self::FRAME_MS >= MIN_SPEECH_MS;
        self.speech_frames = 0;
        self.silence_frames = 0;
        let audio = std::mem::take(&mut self.phrase);
        enough.then_some(audio)
    }

    fn flush(&mut self) -> Option<Vec<f32>> {
        if self.in_speech {
            self.finish()
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// End-to-end check of the pipeline on a real recording:
    ///   NOTEEASY_TEST_WAV=clip.wav (16-bit PCM, any rate, mono/stereo)
    ///   NOTEEASY_TEST_MODEL=ggml-base.en.bin
    ///   cargo test --lib dictation -- --nocapture
    #[test]
    fn transcribes_wav_through_vad() {
        let (Ok(wav), Ok(model)) = (
            std::env::var("NOTEEASY_TEST_WAV"),
            std::env::var("NOTEEASY_TEST_MODEL"),
        ) else {
            eprintln!("skipped: set NOTEEASY_TEST_WAV and NOTEEASY_TEST_MODEL");
            return;
        };
        let bytes = std::fs::read(&wav).unwrap();
        // Minimal WAV parse: find "fmt " and "data" chunks
        let mut i = 12;
        let (mut rate, mut channels, mut data) = (0usize, 1usize, &bytes[0..0]);
        while i + 8 <= bytes.len() {
            let id = &bytes[i..i + 4];
            let len = u32::from_le_bytes(bytes[i + 4..i + 8].try_into().unwrap()) as usize;
            let body = &bytes[i + 8..(i + 8 + len).min(bytes.len())];
            if id == b"fmt " {
                channels = u16::from_le_bytes([body[2], body[3]]) as usize;
                rate = u32::from_le_bytes(body[4..8].try_into().unwrap()) as usize;
            } else if id == b"data" {
                data = body;
            }
            i += 8 + len + (len & 1);
        }
        let mono: Vec<f32> = data
            .chunks_exact(2 * channels)
            .map(|f| {
                f.chunks_exact(2)
                    .map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0)
                    .sum::<f32>()
                    / channels as f32
            })
            .collect();
        // Add 2s of trailing silence so the last phrase closes, then feed the
        // audio in 10 ms mic-sized chunks like the real callback does.
        let mut mono = mono;
        mono.extend(std::iter::repeat(0.0).take(rate * 2));
        let mut rs = Resampler::new(rate, SAMPLE_RATE);
        let mut vad = Vad::new();
        let ctx = WhisperContext::new_with_params(&model, WhisperContextParameters::default())
            .unwrap();
        let mut state = ctx.create_state().unwrap();
        let mut pending = Vec::new();
        let mut phrases = 0;
        for chunk in mono.chunks(rate / 100) {
            pending.extend(rs.process(chunk));
            const FRAME: usize = SAMPLE_RATE * 30 / 1000;
            while pending.len() >= FRAME {
                let frame: Vec<f32> = pending.drain(..FRAME).collect();
                if let VadEvent::Phrase(audio) = vad.push(&frame) {
                    phrases += 1;
                    let t = std::time::Instant::now();
                    let text = run_whisper(&mut state, &audio);
                    eprintln!(
                        "phrase {phrases}: {:.1}s audio, {:.2}s to transcribe: {text:?}",
                        audio.len() as f32 / SAMPLE_RATE as f32,
                        t.elapsed().as_secs_f32()
                    );
                }
            }
        }
        assert!(phrases > 0, "no phrases detected");
    }
}
