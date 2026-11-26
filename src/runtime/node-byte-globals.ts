import { Buffer } from 'node:buffer';

// Bundled Node libraries receive file Buffers across the Extension Host VM boundary.
// Their lexical byte constructor must share Buffer's intrinsic prototype.
const Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor as Uint8ArrayConstructor;

export { Uint8Array };
