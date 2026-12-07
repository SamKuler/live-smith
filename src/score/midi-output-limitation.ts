import type { Element } from '@xmldom/xmldom';
import type { PlaybackNote } from './source-playback.js';
import { ScoreError } from './types.js';

/** A file limitation with the exact native input or encoded endpoint which caused it. */
export class MidiOutputLimitation extends ScoreError {
  readonly #source: string;
  private constructor(error: ScoreError, reason: string, source: unknown, readonly address?: string) {
    super(error.code, error.displayMessage);
    this.#source = JSON.stringify([reason,source]);
  }
  inSource(id: string): MidiOutputLimitation {
    return new MidiOutputLimitation(this, 'project-source', [id,this.#source], this.address);
  }
  matches(other: MidiOutputLimitation): boolean {
    return this.#source === other.#source;
  }
  static xml(reason: 'instrument' | 'note-expression' | 'local-control' | 'grace-timing' | 'note-timing', error: unknown, element: Element, input: unknown): never {
    if (!(error instanceof ScoreError) || error.code !== 'unsupported-musicxml' || error instanceof MidiOutputLimitation) throw error;
    const path: [string, string | null, number][] = [];
    for (let current: Element | null = element; current; current = current.parentNode?.nodeType === 1 ? current.parentNode as Element : null) {
      const id = current.getAttribute('id');
      let index = 0;
      for (let prior = current.previousSibling; prior; prior = prior.previousSibling)
        if (prior.nodeType === 1 && prior.localName === current.localName && prior.namespaceURI === current.namespaceURI &&
          (prior as Element).getAttribute('id') === id) index++;
      path.push([current.localName!, id, index]);
    }
    throw new MidiOutputLimitation(error, reason, [path,element.toString(),input]);
  }
  static conductor(message: ConstructorParameters<typeof ScoreError>[1], controls: unknown) {
    return new MidiOutputLimitation(new ScoreError('unsupported-musicxml',message), 'conductor', controls);
  }
  static devicePorts(part: string, devices: readonly {id: string | null; port: number}[]): never {
    throw new MidiOutputLimitation(new ScoreError('unsupported-musicxml','MIDI export requires one explicit MIDI device port per part.'),
      'part-device-ports', [part,devices]);
  }
  static channelError(reason: 'shared-transitions' | 'shared-state' | 'authored-source-state' | 'recorded-control-state',
    message: ConstructorParameters<typeof ScoreError>[1], address: string, input: unknown): MidiOutputLimitation {
    return new MidiOutputLimitation(new ScoreError('unsupported-musicxml',message), reason, [address,input],address);
  }
  static channel(...args: Parameters<typeof MidiOutputLimitation.channelError>): never {
    throw MidiOutputLimitation.channelError(...args);
  }
  static endpointError(reason: 'overlapping-groups' | 'collapsed-duration' | 'changed-pairing' | 'invalid-timing', message: string,
    note: PlaybackNote, division: number | undefined, pairedWith?: PlaybackNote): MidiOutputLimitation {
    const endpoint = (n: PlaybackNote) => [n.groupId,n.sourceId,n.partId,n.on.traversal,n.on.at.toFraction(),n.off.at.toFraction(),
      n.on.port,n.on.event,n.off.port,n.off.event];
    const address = note.on.event.kind === 'channel' ? note.on.port + ':' + (note.on.event.status & 15) : undefined;
    return new MidiOutputLimitation(new ScoreError('unsupported-musicxml',message),
      reason, [division,endpoint(note),pairedWith && endpoint(pairedWith)], address);
  }
  static endpoint(...args: Parameters<typeof MidiOutputLimitation.endpointError>): never {
    throw MidiOutputLimitation.endpointError(...args);
  }
}
