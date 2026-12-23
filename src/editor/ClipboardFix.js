import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { DOMSerializer, DOMParser as PMDOMParser, Slice, Fragment } from "@tiptap/pm/model";
import { htmlToMarkdown, looksLikeMarkdown, markdownToHtml } from "../utils/markdown.js";

/**
 * Makes copy/paste behave like a plain notepad:
 * - Plain-text copy uses one newline between lines (ProseMirror's default is a
 *   blank line between every paragraph).
 * - HTML copy marks paragraphs with margin:0 so Word, Gmail, etc. don't add
 *   paragraph spacing between every line.
 * - Pasted plain text keeps each line (including blank lines) as one paragraph.
 * - Markdown: copying from a .md file puts markdown on the plain-text
 *   clipboard; pasting markdown text into a formatted note formats it.
 */
export const ClipboardFix = Extension.create({
  name: "clipboardFix",

  addOptions() {
    return { getMode: () => "plain" };
  },

  addProseMirrorPlugins() {
    const schema = this.editor.schema;
    const base = DOMSerializer.fromSchema(schema);
    const nodes = { ...base.nodes };
    const baseParagraph = nodes.paragraph;
    if (baseParagraph) {
      nodes.paragraph = (node) => {
        const spec = baseParagraph(node);
        if (Array.isArray(spec) && typeof spec[0] === "string") {
          const hasAttrs =
            spec[1] && typeof spec[1] === "object" && !Array.isArray(spec[1]) &&
            !(spec[1] instanceof Node);
          const attrs = hasAttrs ? { ...spec[1] } : {};
          attrs.style = `${attrs.style ? `${attrs.style};` : ""}margin:0`;
          return hasAttrs
            ? [spec[0], attrs, ...spec.slice(2)]
            : [spec[0], attrs, ...spec.slice(1)];
        }
        return spec;
      };
    }
    const clipboardSerializer = new DOMSerializer(nodes, base.marks);
    const getMode = this.options.getMode;

    return [
      new Plugin({
        key: new PluginKey("clipboardFix"),
        props: {
          clipboardSerializer,
          clipboardTextSerializer(slice) {
            if (getMode() === "markdown") {
              const div = document.createElement("div");
              div.appendChild(base.serializeFragment(slice.content));
              return htmlToMarkdown(div.innerHTML, { trailingNewline: false });
            }
            return slice.content.textBetween(0, slice.content.size, "\n", "\n");
          },
          clipboardTextParser(text, _$context, plain, view) {
            const mode = getMode();
            if (
              !plain &&
              (mode === "markdown" || mode === "rich") &&
              looksLikeMarkdown(text)
            ) {
              const div = document.createElement("div");
              div.innerHTML = markdownToHtml(text).html;
              return PMDOMParser.fromSchema(view.state.schema).parseSlice(div);
            }
            const lines = text.replace(/\r\n?/g, "\n").split("\n");
            const paragraph = view.state.schema.nodes.paragraph;
            const blocks = lines.map((line) =>
              paragraph.create(null, line ? view.state.schema.text(line) : null),
            );
            return new Slice(Fragment.from(blocks), 1, 1);
          },
        },
      }),
    ];
  },
});

export default ClipboardFix;
