// The clip maker's worker (clip.ts): runs after Mediabunny's own code in a blob: worker, so it is
// loaded as text, never bundled. Mediabunny is the global its bundle defines.
/* global Mediabunny */
"use strict";
// Runs in the worker, after Mediabunny: cuts { file, start, end, encode } (seconds from the file's start).
(() => {
  const M = Mediabunny;
  self.onmessage = async (e) => {
    const m = e.data;
    try {
      const input = new M.Input({ source: new M.BlobSource(m.file), formats: M.ALL_FORMATS });
      const v = await input.getPrimaryVideoTrack();
      if (!v) throw new Error("no picture in it");
      const first = await v.getFirstTimestamp();
      const start = first + m.start, end = first + m.end;
      const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: "in-memory" }), target: new M.BufferTarget() });
      let video = {};
      if (m.encode) {
        const codec = await M.getFirstEncodableVideoCodec(["avc", "vp9", "av1"], { width: v.displayWidth, height: v.displayHeight, quality: M.QUALITY_HIGH });
        if (!codec) throw new Error("this browser can't encode video; untick MAX COMPATIBILITY");
        video = { codec, quality: M.QUALITY_HIGH, forceTranscode: true };
      }
      const c = await M.Conversion.init({
        input, output, tracks: "primary", trim: { start, end }, video,
        // Copy: keep the key frame before IN and what follows; the edit list hides them.
        ...(m.encode ? {} : { copy: { mode: "forced", boundaryPolicy: "expand" } }),
      });
      if (!c.isValid || c.discardedTracks.length) throw new Error(m.encode ? "this browser can't convert it; untick MAX COMPATIBILITY" : "it can't be cut without encoding it again; tick MAX COMPATIBILITY");
      c.onProgress = (p) => self.postMessage({ progress: p });
      await c.execute();
      const bytes = output.target.buffer;
      self.postMessage({ bytes }, [bytes]);
    } catch (err) {
      self.postMessage({ error: String((err && err.message) || err) });
    }
  };
})();
