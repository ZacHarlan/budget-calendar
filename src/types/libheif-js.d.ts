/** The HEIC decoder's browser bundle (WebAssembly built in): just what receiptPictures uses. */
declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
  interface HeifImage {
    get_width(): number;
    get_height(): number;
    /** Writes RGBA pixels into `target.data`; calls back with it, or null on failure. */
    display(target: { width: number; height: number; data: Uint8ClampedArray }, done: (result: unknown) => void): void;
    free?(): void;
  }
  export interface HeifModule {
    HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] };
  }
  const factory: (options?: object) => HeifModule;
  export default factory;
}
