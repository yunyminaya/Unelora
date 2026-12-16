const KINDS = new Set(["agenda", "event_add", "reminders_list", "reminder_add", "contact_find", "mac_note_add", "mac_notes_find"]);
export const isPersonalCommand = (command) => KINDS.has(command?.kind);

const LISTED = 10;
/** macOS asks the person before the first use of each app, and the script waits for that answer. */
const ASKING_MS = 40_000;

/** Calendar's own scripting leaves out the later days of a repeating event, so events are read with EventKit.
 * EKAuthorizationStatus since macOS 14: 0 not asked yet, 3 full access, 4 adding only. */
export const SCRIPT = String.raw`
ObjC.import("EventKit");
const NS = (date) => $.NSDate.dateWithTimeIntervalSince1970(date.getTime() / 1000);
const status = () => Number($.EKEventStore.authorizationStatusForEntityType(0));
function events(enough) {
  const before = status();
  if (!enough.includes(before) && (before === 0 || before === 4)) {
    $.EKEventStore.alloc.init.requestFullAccessToEventsWithCompletion(() => {});
    for (let waited = 0; status() === before && waited < 350; waited += 1) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
  }
  if (!enough.includes(status())) throw new Error("access to the calendar is off: System Settings, Privacy & Security, Calendars, Unelora");
  return $.EKEventStore.alloc.init;
}
const ACTIONS = {
  agenda: ({ days, skip }) => {
    const from = new Date(), to = new Date();
    if (skip) from.setHours(24 * skip, 0, 0, 0);
    to.setHours(24 * (skip + days), 0, 0, 0);
    const store = events([3]);
    return ObjC.unwrap(store.eventsMatchingPredicate(store.predicateForEventsWithStartDateEndDateCalendars(NS(from), NS(to), $())))
      .map((one) => ({ title: ObjC.unwrap(one.title), at: one.startDate.timeIntervalSince1970 * 1000, allDay: Boolean(one.allDay) }))
      .sort((a, b) => a.at - b.at);
  },
  event_add: ({ title, at }) => {
    const store = events([3, 4]), start = new Date(at), event = $.EKEvent.eventWithEventStore(store);
    if (!store.defaultCalendarForNewEvents || store.defaultCalendarForNewEvents.isNil()) throw new Error("the Mac has no calendar to add to");
    event.title = title; event.startDate = NS(start); event.endDate = NS(new Date(start.getTime() + 3600000)); event.calendar = store.defaultCalendarForNewEvents;
    if (!store.saveEventSpanCommitError(event, 0, true, $())) throw new Error("the calendar did not save it");
    return null;
  },
  reminders_list: () => {
    const open = Application("Reminders").reminders.whose({ completed: false }), names = open.name(), due = open.dueDate();
    return names.map((title, i) => ({ title, at: due[i] ? due[i].getTime() : null })).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  },
  reminder_add: ({ title, at }) => {
    const app = Application("Reminders");
    app.defaultList().reminders.push(app.Reminder({ name: title, ...(at ? { dueDate: new Date(at), remindMeDate: new Date(at) } : {}) }));
    return null;
  },
  contact_find: ({ name }) => Application("Contacts").people.whose({ name: { _contains: name } })().slice(0, 4)
    .map((one) => ({ name: one.name(), ways: [...one.phones.value(), ...one.emails.value()] })),
  mac_note_add: ({ text }) => {
    const app = Application("Notes"), safe = text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    app.defaultAccount().defaultFolder().notes.push(app.Note({ body: safe }));
    return null;
  },
  mac_notes_find: ({ text }) => {
    const found = Application("Notes").notes.whose({ _or: [{ name: { _contains: text } }, { plaintext: { _contains: text } }] });
    return found.name().map((title) => ({ title }));
  },
};
function run(argv) { const { kind, ...input } = JSON.parse(argv[0]); return JSON.stringify(ACTIONS[kind](input)); }
`;

const DAYS = { today: { skip: 0, days: 1 }, tomorrow: { skip: 1, days: 1 }, week: { skip: 0, days: 7 } };

const words = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 200 && !/\p{Cc}/u.test(value);
const moment = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(value) && !Number.isNaN(Date.parse(value));

/** The fields a personal command carries, or null when one is malformed. */
export function personalFields(command) {
  switch (command.kind) {
    case "agenda": return Object.hasOwn(DAYS, command.when) ? ["when"] : null;
    case "event_add": return words(command.title) && moment(command.at) ? ["title", "at"] : null;
    case "reminder_add": return words(command.title) && (command.at === undefined || moment(command.at)) ? ["title", "at"] : null;
    case "contact_find": return words(command.name) ? ["name"] : null;
    case "mac_note_add":
    case "mac_notes_find": return words(command.text) ? ["text"] : null;
    default: return [];
  }
}

const cut = (text) => { const line = String(text ?? "").replace(/\s+/gu, " ").trim(); return line.length > 120 ? `${line.slice(0, 119)}…` : line; };

/** Reads or adds to the person's own Mac apps and returns the words that answer it. */
export async function runPersonalCommand(command, host, signal) {
  if (host.platform !== "darwin") throw new Error("nothing was read or saved: this works only on a Mac");
  const es = command.language === "es";
  const say = (spanish, english) => (es ? spanish : english);
  const { language: _language, when, ...input } = command;
  const found = JSON.parse(await host.run("/usr/bin/osascript", ["-l", "JavaScript", "-e", SCRIPT, JSON.stringify({ ...input, ...(when ? DAYS[when] : {}) })], signal, ASKING_MS));
  const spoken = (at, options) => new Intl.DateTimeFormat(es ? "es-US" : "en-US", options).format(new Date(at));
  const hour = { hour: "numeric", minute: "2-digit" }, day = { weekday: "long", day: "numeric", month: "long" };
  const more = (all) => (all.length > LISTED ? say(` Y ${all.length - LISTED} más.`, ` And ${all.length - LISTED} more.`) : "");
  switch (command.kind) {
    case "agenda": {
      const which = { today: say("Hoy", "Today"), tomorrow: say("Mañana", "Tomorrow"), week: say("En los próximos siete días", "In the next seven days") }[when];
      if (!found.length) return say(`${which} no tienes nada en el calendario de la Mac.`, `${which} there is nothing in the Mac's calendar.`);
      const line = (one) => `${[when === "week" ? spoken(one.at, day) : "", one.allDay ? say("todo el día", "all day") : spoken(one.at, hour)].filter(Boolean).join(", ")}: ${cut(one.title)}`;
      return `${which}, ${say("en el calendario de la Mac", "in the Mac's calendar")}: ${found.slice(0, LISTED).map(line).join("; ")}.${more(found)}`;
    }
    case "event_add": return say(`Listo: puse «${command.title}» en el calendario de la Mac para el ${spoken(command.at, day)} a las ${spoken(command.at, hour)}.`, `Done: "${command.title}" is in the Mac's calendar for ${spoken(command.at, day)} at ${spoken(command.at, hour)}.`);
    case "reminder_add": return command.at
      ? say(`Listo: la Mac te recordará «${command.title}» el ${spoken(command.at, day)} a las ${spoken(command.at, hour)}.`, `Done: the Mac will remind you of "${command.title}" on ${spoken(command.at, day)} at ${spoken(command.at, hour)}.`)
      : say(`Listo: anoté «${command.title}» en los Recordatorios de la Mac, sin hora.`, `Done: "${command.title}" is in the Mac's Reminders, with no time.`);
    case "reminders_list":
      if (!found.length) return say("No tienes recordatorios pendientes en la Mac.", "There are no open reminders on the Mac.");
      return `${say("Recordatorios de la Mac", "The Mac's reminders")}: ${found.slice(0, LISTED).map((one) => `${cut(one.title)}${one.at ? ` (${spoken(one.at, day)}, ${spoken(one.at, hour)})` : ""}`).join("; ")}.${more(found)}`;
    case "contact_find":
      if (!found.length) return say(`No encontré a ${command.name} en los contactos de la Mac.`, `${command.name} is not in the Mac's contacts.`);
      return `${found.map((one) => `${cut(one.name)}: ${one.ways.length ? one.ways.slice(0, 4).map(cut).join(", ") : say("sin teléfono ni correo", "no phone or email")}`).join(". ")}.`;
    case "mac_note_add": return say("Listo: guardé la nota en la Mac.", "Done: the note is saved on the Mac.");
    default:
      if (!found.length) return say(`Ninguna nota de la Mac habla de «${command.text}».`, `No note on the Mac mentions "${command.text}".`);
      return `${say(`Notas de la Mac que hablan de «${command.text}»`, `Notes on the Mac that mention "${command.text}"`)}: ${found.slice(0, LISTED).map((one) => cut(one.title)).join("; ")}.${more(found)}`;
  }
}
