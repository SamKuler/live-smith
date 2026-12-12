import type { JSDOM } from 'jsdom';
import type { createScoreWorkspace } from '../../../../src/ui/client/score/workspace.js';

/** Deliver host DTOs through browser JSON while retaining the harness's controlled promises and events. */
export function workspaceWire(window: JSDOM['window'], create: typeof createScoreWorkspace): typeof createScoreWorkspace {
  const receive = <T>(value: T): T => window.JSON.parse(JSON.stringify({ result: value })).result;
  const reply = <Args extends unknown[], Response>(action: (...args: Args) => Promise<Response>) =>
    async (...args: Args): Promise<Response> => receive(await action(...args));
  return options => {
    const actions = options.actions;
    const view = create({ ...options, initial: receive(options.initial), actions: {
      ...actions,
      edit: reply(actions.edit), history: reply(actions.history),
      ...(actions.sourceView ? { sourceView: reply(actions.sourceView) } : {}),
      ...(actions.inspectMidiControls ? { inspectMidiControls: reply(actions.inspectMidiControls) } : {}),
      ...(actions.inspectStaffTuning ? { inspectStaffTuning: reply(actions.inspectStaffTuning) } : {}),
      ...(actions.inspectStaffRole ? { inspectStaffRole: reply(actions.inspectStaffRole) } : {}),
      ...(actions.clipboard ? { clipboard: {
        write: reply(actions.clipboard.write), cut: reply(actions.clipboard.cut), read: reply(actions.clipboard.read),
        inspect: reply(actions.clipboard.inspect), paste: reply(actions.clipboard.paste),
      } } : {}),
      ...(actions.passages ? { passages: {
        save: reply(actions.passages.save), sources: reply(actions.passages.sources),
        preview: reply(actions.passages.preview), list: reply(actions.passages.list),
        inspect: reply(actions.passages.inspect), paste: reply(actions.passages.paste),
      } } : {}),
      ...(actions.notationPresets ? { notationPresets: {
        list: reply(actions.notationPresets.list), read: reply(actions.notationPresets.read),
        save: reply(actions.notationPresets.save), remove: reply(actions.notationPresets.remove),
      } } : {}),
    } });
    const update = view.update;
    view.update = next => update(receive(next));
    return view;
  };
}
