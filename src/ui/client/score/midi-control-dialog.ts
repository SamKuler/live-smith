import Fraction from 'fraction.js';
import type { ScoreMidiControl, ScoreMidiControlEdit, ScoreMidiControlInspection, ScoreMidiControlQuery } from '../../../score/midi-control-types.js';
import { closeScoreIcon, createScoreIconButton, removeScoreRowIcon } from './icon-button.js';
import { disambiguateScoreLabels, scoreNameLabels } from './labels.js';

type MidiEvent = ScoreMidiControlInspection['events'][number];
type Track = ScoreMidiControlInspection['tracks'][number];
const kinds = { cc: 'Control change', 'pitch-bend': 'Pitch bend', 'program-change': 'Program change' } as const;
const midiChannels = Array.from({ length: 16 }, (_, i) => i + 1);

export function createMidiControlDialog(options: {
  t(text: string, values?: Record<string, string>): string;
  errorText(reason: unknown): string;
  inspect(query: ScoreMidiControlQuery): Promise<ScoreMidiControlInspection>;
  submit(edit: ScoreMidiControlEdit, onError: (reason: unknown) => void): Promise<{ focusEventId?: string } | false>;
  onClose(): void;
}) {
  const { t } = options;
  const element = document.createElement('dialog');
  element.className = 'score-midi-dialog';
  function named<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
    const node = document.createElement(tag);
    node.dataset.label = text;
    node.textContent = t(text);
    return node;
  }
  function icon(label: string, path: string) {
    const button = createScoreIconButton(t(label), path);
    button.dataset.iconLabel = label;
    return button;
  }
  function select(name: string) {
    const control = document.createElement('select');
    control.name = 'midi-' + name;
    return control;
  }
  function number(name: string, min: number, max: number) {
    const input = document.createElement('input');
    input.type = 'number'; input.name = 'midi-' + name; input.required = true;
    input.min = String(min); input.max = String(max);
    return input;
  }
  function field(label: string, input: HTMLElement) {
    const node = document.createElement('label');
    node.append(named('span', label), input);
    return node;
  }
  const header = document.createElement('header');
  const close = icon('Close', closeScoreIcon);
  const timing = document.createElement('span');
  header.append(named('h2', 'MIDI events'), timing, close);
  const form = document.createElement('form'), fields = document.createElement('fieldset');
  const filters = document.createElement('div');
  filters.className = 'score-midi-filters';
  const track = select('track'), filterChannel = select('filter-channel'), filterKind = select('filter-kind'), filterCC = select('filter-controller');
  const trackField = field('MIDI track', track), channelFilterField = field('Channel', filterChannel);
  const ccFilterField = field('CC', filterCC);
  filters.append(trackField, channelFilterField, field('Type', filterKind), ccFilterField);
  for (const control of [filterChannel, filterKind, filterCC]) {
    const all = named('option', 'All'); all.value = ''; control.append(all);
  }
  for (let i = 0; i <= 127; i++) filterCC.add(new Option(String(i), String(i)));

  const list = document.createElement('div'), columns = document.createElement('div'), rows = document.createElement('div');
  list.className = 'score-midi-list';
  columns.className = 'score-midi-columns';
  const beatColumn = named('span', 'Beat');
  columns.append(named('span', 'MIDI tick'), beatColumn, ...['Port', 'Channel', 'Type', 'Value'].map(text => named('span', text)));
  rows.setAttribute('role', 'radiogroup');
  const empty = named('p', 'No matching events');
  list.append(columns, rows, empty);
  const actions = document.createElement('div'), count = document.createElement('span');
  actions.className = 'score-midi-actions';
  const prev = icon('Previous page', 'm15 5-7 7 7 7'), next = icon('Next page', 'm9 5 7 7-7 7');
  const create = icon('New event', 'M12 4v16M4 12h16'), remove = icon('Delete event', removeScoreRowIcon);
  actions.append(count, prev, next, create, remove);

  const details = document.createElement('div');
  details.className = 'score-midi-details';
  const tick = number('tick', 0, 0), kind = select('kind');
  const nativeChannel = number('channel', 1, 16), partChannel = select('channel');
  let channel: HTMLInputElement | HTMLSelectElement = nativeChannel;
  for (const control of [kind, filterKind]) for (const [value, name] of Object.entries(kinds)) {
    const option = named('option', name); option.value = value; control.append(option);
  }
  const controller = number('controller', 0, 127), value = number('value', 0, 127);
  const ccField = field('CC', controller), valueField = field('Value', value);
  details.append(field('MIDI tick', tick), field('Channel', channel), field('Type', kind), ccField, valueField);
  const footer = document.createElement('div');
  footer.className = 'score-midi-footer';
  const beat = document.createElement('output'), before = select('before'), order = field('Place before', before);
  const apply = document.createElement('button');
  apply.type = 'submit'; apply.className = 'primary';
  footer.append(beat, order, apply);
  const status = document.createElement('p'), error = document.createElement('p'), retry = named('button', 'Retry');
  status.setAttribute('role', 'status'); error.setAttribute('role', 'alert'); error.className = 'score-error';
  retry.type = 'button'; retry.className = 'secondary';
  fields.append(filters, list, actions, details, footer); fields.hidden = true;
  form.append(fields); element.append(header, form, status, error, retry);

  let page: ScoreMidiControlInspection, current: Track, selected: MidiEvent | undefined;
  function requestTask() {
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    return { done, finish };
  }
  let pending: ReturnType<typeof requestTask> | undefined, orderRequest: ReturnType<typeof requestTask> | undefined;
  function beatAt(at: number) {
    return new Fraction(at, current.ticksPerQuarterNote).add(1).toFraction(true);
  }
  function describe(event: MidiEvent) {
    return event.control.kind === 'cc' ? 'CC ' + event.control.controller : t(kinds[event.control.kind]);
  }
  function setChannels(filter?: number) {
    const channels = current.notation ? current.channels : midiChannels;
    const choices = () => channels.map(value => new Option(String(value), String(value)));
    filterChannel.replaceChildren(filterChannel.options[0]!, ...choices());
    filterChannel.value = filter === undefined ? '' : String(filter);
    channelFilterField.hidden = channels.length === 1;
    const input = current.notation ? partChannel : nativeChannel;
    if (current.notation) {
      partChannel.replaceChildren(...choices());
      partChannel.disabled = channels.length === 1;
    }
    if (channel !== input) { channel.replaceWith(input); channel = input; }
  }
  function showPage() {
    trackField.firstElementChild!.textContent = t(current.notation ? 'Part' : 'MIDI track');
    beatColumn.textContent = t(current.notation ? 'Written beat' : 'Beat');
    const labels = disambiguateScoreLabels(current.notation
      ? scoreNameLabels('part', page.tracks.map(item => item.name))
      : page.tracks.map(item => [t('Track {number}', { number: String(item.index) }), item.name].filter(Boolean).join(' · ')));
    track.replaceChildren(...labels.map((label, i) => new Option(label, String(i))));
    track.selectedIndex = page.tracks.indexOf(current);
    timing.textContent = t('{ppq} PPQ · End tick {end}', { ppq: String(current.ticksPerQuarterNote), end: String(current.endTick) });
    tick.max = String(current.endTick);
    ccFilterField.hidden = filterKind.value !== 'cc';
    count.textContent = page.total ? (page.offset + 1) + '–' + (page.offset + page.events.length) + ' / ' + page.total : t('New event');
    prev.hidden = next.hidden = page.total <= page.limit;
    prev.disabled = page.offset === 0;
    next.disabled = page.offset + page.limit >= page.total;
    empty.hidden = page.total > 0;
    const focused = rows.contains(document.activeElement);
    rows.replaceChildren(...page.events.map(event => {
      const row = document.createElement('label'), choice = document.createElement('input');
      choice.type = 'radio'; choice.name = 'midi-event'; choice.value = event.eventId;
      choice.checked = selected === event;
      choice.addEventListener('change', () => { error.hidden = true; choose(event); });
      const cells = [event.tick, beatAt(event.tick), event.port, event.channel, describe(event), event.control.value];
      choice.setAttribute('aria-label', cells.map((text, i) => columns.children[i]!.textContent + ' ' + text).join(', '));
      row.append(choice, ...cells.map(text => {
        const cell = document.createElement('span'); cell.textContent = String(text); return cell;
      }));
      return row;
    }));
    if (focused) rows.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true });
  }
  function point() {
    const type = kind.value as ScoreMidiControl['kind'];
    const control: ScoreMidiControl = type === 'cc' ? { kind: type, controller: controller.valueAsNumber, value: value.valueAsNumber }
      : { kind: type, value: value.valueAsNumber };
    return { tick: tick.valueAsNumber, channel: Number(channel.value), control };
  }
  type OrderPage = Pick<ScoreMidiControlInspection, 'events' | 'offset' | 'total' | 'limit'>;
  let orderTick: number | undefined, orderPage: OrderPage | undefined;
  let anchor: { event: MidiEvent; index: number } | undefined;
  function resetOrder() {
    orderRequest?.finish();
    orderRequest = orderPage = orderTick = anchor = undefined;
    before.replaceChildren(); order.hidden = true;
  }
  function renderOrder() {
    const currentOrder = orderPage, chosen = anchor;
    const option = (event: MidiEvent, index: number) => {
      const text = ['#' + (index + 1), t('Port {port}', { port: String(event.port) }),
        t('Channel {channel}', { channel: String(event.channel) }), describe(event), event.control.value].join(' · ');
      return new Option(text, event.eventId);
    };
    function navigate(label: string, offset: number) {
      const page = new Option(t(label), '');
      page.dataset.offset = String(offset);
      before.add(page);
    }
    before.disabled = !!orderRequest;
    before.replaceChildren(new Option(t(orderRequest ? 'Loading…' : orderTick === selected?.tick ? 'Keep order' : 'Default order'), ''));
    if (chosen && !currentOrder?.events.some(item => item.eventId === chosen.event.eventId)) before.add(option(chosen.event, chosen.index));
    if (currentOrder) {
      const { events, offset, total, limit } = currentOrder;
      for (const [i, event] of events.entries()) {
        if (event.eventId !== selected?.eventId) before.add(option(event, offset + i));
      }
      if (offset) navigate('Previous events at this tick…', Math.max(0, offset - limit));
      if (offset + limit < total) navigate('Next events at this tick…', offset + limit);
    } else if (!orderRequest) navigate('Retry', 0);
    if (chosen) before.value = chosen.event.eventId;
    order.hidden = !orderRequest && before.options.length === 1;
  }
  async function readOrder(at: number, offset = 0) {
    const refocus = document.activeElement === before;
    const task = orderRequest = requestTask();
    renderOrder();
    try {
      const { trackId, groupId } = page;
      const result = await options.inspect({ groupId, trackId, tick: at, offset, limit: 64 });
      if (orderRequest === task) orderPage = result;
    } catch (reason) {
      if (orderRequest === task) showError(reason);
    } finally {
      if (orderRequest === task) {
        orderRequest = undefined;
        renderOrder();
        if (refocus && (document.activeElement === document.body || document.activeElement === element)) before.focus({ preventScroll: true });
        task.finish();
      }
    }
  }
  function updateOrder(at: number) {
    if (at !== orderTick) {
      resetOrder();
      if (!Number.isInteger(at) || at < 0 || at > current.endTick) return;
      orderTick = at;
      // An unfiltered page covers the tick only when neither boundary can split its group.
      const complete = !filterChannel.value && !filterKind.value && (!page.offset || page.events[0]!.tick < at)
        && (page.offset + page.events.length === page.total || page.events.at(-1)!.tick > at);
      if (!complete) { void readOrder(at); return; }
      const events = page.events.filter(event => event.tick === at);
      orderPage = { events, offset: 0, total: events.length, limit: page.limit };
    }
    renderOrder();
  }
  function updateDetails(event?: Event) {
    const bend = kind.value === 'pitch-bend';
    value.min = bend ? '-8192' : '0'; value.max = bend ? '8191' : '127';
    valueField.firstElementChild!.textContent = t(bend ? 'Value (−8192…8191)' : kind.value === 'program-change' ? 'Program (0…127)' : 'Value (0…127)');
    controller.disabled = ccField.hidden = kind.value !== 'cc';
    const at = tick.valueAsNumber;
    if (!event || at !== orderTick) {
      beat.textContent = Number.isInteger(at) && at >= 0 && at <= current.endTick
        ? t(current.notation ? 'Written beat {beat}' : 'Beat {beat}', { beat: beatAt(at) }) : '';
      updateOrder(at);
    }
    create.disabled = remove.disabled = !selected;
    apply.textContent = t(selected ? 'Apply' : 'Add event');
    apply.disabled = !!selected && !before.value && at === selected.tick && Number(channel.value) === selected.channel
      && kind.value === selected.control.kind && value.valueAsNumber === selected.control.value
      && (selected.control.kind !== 'cc' || controller.valueAsNumber === selected.control.controller);
  }
  function choose(event?: MidiEvent) {
    selected = event;
    tick.value = String(event?.tick ?? 0);
    channel.value = String(event?.channel ?? (Number(filterChannel.value) || current.channels[0] || 1));
    kind.value = event?.control.kind ?? (filterKind.value || 'cc');
    controller.value = event?.control.kind === 'cc' ? String(event.control.controller) : filterCC.value || '1';
    value.value = String(event?.control.value ?? 0);
    anchor = undefined;
    updateDetails();
  }
  function query(offset: number): ScoreMidiControlQuery {
    const target = page?.tracks[track.selectedIndex];
    const filter = Number(filterChannel.value);
    const keepChannel = !target?.notation || target.channels.length > 1 && target.channels.includes(filter);
    const type = filterKind.value as ScoreMidiControl['kind'];
    return {
      ...(target && { groupId: target.groupId, trackId: target.trackId }),
      ...(filter && keepChannel && { channel: filter }),
      ...(type && { kind: type }),
      ...(type === 'cc' && filterCC.value && { controller: Number(filterCC.value) }),
      ...(offset && { offset }),
    };
  }
  function showError(reason: unknown) {
    error.textContent = options.errorText(reason); error.hidden = false;
  }
  function load(offset = 0, edit?: ScoreMidiControlEdit) {
    if (!element.open || fields.disabled) return;
    const request = query(offset);
    const focus = document.activeElement;
    fields.disabled = true;
    retry.hidden = error.hidden = true;
    element.setAttribute('aria-busy', 'true');
    status.textContent = t('Loading…'); status.hidden = !fields.hidden;
    pending = requestTask();
    void (async () => {
      try {
        if (edit) {
          const receipt = await options.submit(edit, showError);
          if (!receipt) return;
          if (receipt.focusEventId) request.focusEventId = receipt.focusEventId;
        }
        if (!element.open) return;
        let result = await options.inspect(request);
        if (!element.open) return;
        if (result.offset && !result.events.length) {
          result = await options.inspect({ ...request, offset: Math.max(0, result.offset - result.limit) });
          if (!element.open) return;
        }
        const neighbor = edit && selected ? page.offset + page.events.indexOf(selected) - result.offset : 0;
        resetOrder();
        page = result;
        current = page.tracks.find(item => item.trackId === page.trackId && item.groupId === page.groupId)!;
        setChannels(request.channel);
        fields.hidden = false;
        const updated = page.events.find(item => item.eventId === request.focusEventId);
        choose(updated ?? page.events[Math.min(neighbor, page.events.length - 1)]);
        showPage();
        const activeRow = rows.querySelector<HTMLInputElement>('input:checked');
        if (activeRow) activeRow.parentElement!.scrollIntoView?.({ block: 'nearest' });
      } catch (reason) {
        if (!element.open) return;
        fields.hidden = true;
        retry.hidden = false;
        showError(reason);
      } finally {
        pending?.finish(); pending = undefined;
        fields.disabled = false;
        status.hidden = true;
        element.setAttribute('aria-busy', 'false');
        const active = document.activeElement;
        if (element.open && (active === document.body || active === element || active === close && focus === close)) {
          const held = focus instanceof HTMLElement && fields.contains(focus) && !focus.matches(':disabled') && !focus.closest('[hidden]');
          const target = fields.hidden ? retry : held ? focus : rows.querySelector<HTMLInputElement>('input:checked') ?? tick;
          target.focus({ preventScroll: true });
        }
      }
    })();
  }
  filters.addEventListener('change', () => load());
  prev.addEventListener('click', () => load(Math.max(0, page.offset - page.limit)));
  next.addEventListener('click', () => load(page.offset + page.limit));
  retry.addEventListener('click', () => load());
  create.addEventListener('click', () => {
    selected = undefined;
    error.hidden = true;
    anchor = undefined;
    const checked = rows.querySelector<HTMLInputElement>('input:checked');
    if (checked) checked.checked = false;
    updateDetails();
    tick.focus(); tick.select();
  });
  remove.addEventListener('click', () => {
    if (!selected) return;
    const { groupId, trackId } = page;
    load(page.offset, { type: 'remove-midi-control', groupId, trackId, eventId: selected.eventId });
  });
  details.addEventListener('input', updateDetails);
  details.addEventListener('change', updateDetails);
  before.addEventListener('change', () => {
    const offset = before.selectedOptions[0]?.dataset.offset;
    if (offset !== undefined) {
      error.hidden = true;
      void readOrder(tick.valueAsNumber, Number(offset));
      return;
    }
    const index = orderPage?.events.findIndex(item => item.eventId === before.value) ?? -1;
    anchor = orderPage && index >= 0 ? { event: orderPage.events[index]!, index: orderPage.offset + index } : undefined;
    updateDetails();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!element.open || fields.disabled || fields.hidden || apply.disabled || !form.reportValidity()) return;
    const edit = { groupId: page.groupId, trackId: page.trackId, ...point(), ...(before.value && { beforeEventId: before.value }) };
    load(page.offset, selected ? { ...edit, type: 'update-midi-control', eventId: selected.eventId } : { ...edit, type: 'insert-midi-control' });
  });
  close.addEventListener('click', () => element.close());
  element.addEventListener('close', options.onClose);
  function translate() {
    element.setAttribute('aria-label', t('MIDI events'));
    rows.setAttribute('aria-label', t('MIDI events'));
    if (page) { showPage(); updateDetails(); }
  }
  return {
    element, translate,
    get pending() { return pending?.done ?? orderRequest?.done; },
    open() { translate(); element.showModal(); close.focus(); load(); },
    dispose() {
      pending?.finish();
      resetOrder();
      element.removeEventListener('close', options.onClose);
      if (element.open) element.close();
      element.remove();
    },
  };
}
