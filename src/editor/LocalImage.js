import Image from "@tiptap/extension-image";
import { readLocalImage, resolveLocalImage } from "../utils/localImages.js";

/**
 * Images stored next to the note show in the editor. Only the picture on
 * screen changes; the note keeps the path exactly as written.
 */
export const LocalImage = Image.extend({
  addOptions() {
    return { ...this.parent?.(), getDocPath: () => null };
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("img");
      const { src, alt, title } = node.attrs;
      if (alt) dom.alt = alt;
      if (title) dom.title = title;

      let blobUrl = null;
      let gone = false;
      const path = resolveLocalImage(src, this.options.getDocPath());
      if (path) {
        readLocalImage(path)
          .then((blob) => {
            if (gone) return;
            blobUrl = URL.createObjectURL(blob);
            dom.src = blobUrl;
          })
          .catch(() => {
            dom.classList.add("img-missing");
            dom.alt = alt || src;
            dom.title = `Image not found: ${path}`;
          });
      } else if (src) {
        dom.src = src;
      }
      return {
        dom,
        destroy() {
          gone = true;
          if (blobUrl) URL.revokeObjectURL(blobUrl);
        },
      };
    };
  },
});

export default LocalImage;
