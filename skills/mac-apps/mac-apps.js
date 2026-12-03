// Usage: osascript -l JavaScript mac-apps.js <action> '<json>'
// Reading: calendar-list {days}, reminders-list {}, contacts-find {name}
// Writing: calendar-add {title,start,end,calendar,notes}, reminder-add {title,due,list,notes}, message-send {to,text}
function day(value, name) {
  const at = new Date(value);
  if (!value || isNaN(at)) throw new Error(`${name} must be a date such as 2026-12-31T15:00:00`);
  return at;
}

function need(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

const ACTIONS = {
  "calendar-list": (input) => {
    const days = Math.min(Math.max(Number(input.days) || 7, 1), 31);
    const from = new Date(), to = new Date(Date.now() + days * 86400000), found = [];
    for (const calendar of Application("Calendar").calendars()) {
      const events = calendar.events.whose({ _and: [{ startDate: { _greaterThan: from } }, { startDate: { _lessThan: to } }] });
      const titles = events.summary(), starts = events.startDate(), ends = events.endDate();
      titles.forEach((title, at) => found.push({ calendar: calendar.name(), title, start: starts[at].toISOString(), end: ends[at].toISOString() }));
    }
    return found.sort((a, b) => a.start.localeCompare(b.start)).slice(0, 200);
  },
  "calendar-add": (input) => {
    const app = Application("Calendar"), title = need(input.title, "title"), start = day(input.start, "start"), end = day(input.end, "end");
    if (end <= start) throw new Error("end must come after start");
    const calendar = input.calendar ? app.calendars.byName(input.calendar) : app.calendars.whose({ writable: true })[0];
    const event = app.Event({ summary: title, startDate: start, endDate: end, description: String(input.notes || "") });
    calendar.events.push(event);
    return { added: title, calendar: calendar.name() };
  },
  "reminders-list": () => {
    const open = Application("Reminders").reminders.whose({ completed: false });
    const names = open.name(), due = open.dueDate();
    return names.map((title, at) => ({ title, due: due[at] ? due[at].toISOString() : null })).slice(0, 200);
  },
  "reminder-add": (input) => {
    const app = Application("Reminders"), title = need(input.title, "title");
    const list = input.list ? app.lists.byName(input.list) : app.defaultList();
    const reminder = app.Reminder({ name: title, body: String(input.notes || ""), ...(input.due ? { dueDate: day(input.due, "due") } : {}) });
    list.reminders.push(reminder);
    return { added: title, list: list.name() };
  },
  "contacts-find": (input) => Application("Contacts").people.whose({ name: { _contains: need(input.name, "name") } })().slice(0, 10).map((person) => ({
    name: person.name(), phones: person.phones.value(), emails: person.emails.value(),
  })),
  "message-send": (input) => {
    const app = Application("Messages"), to = need(input.to, "to"), text = need(input.text, "text");
    const account = app.accounts.whose({ serviceType: "iMessage", enabled: true })[0];
    app.send(text, { to: account.participants.byId(`${account.id()}:${to}`) });
    return { handedToMessages: to };
  },
};

globalThis.run = (argv) => {
  const action = Object.prototype.hasOwnProperty.call(ACTIONS, argv[0]) ? ACTIONS[argv[0]] : null;
  if (!action) throw new Error(`Unknown action. Use one of: ${Object.keys(ACTIONS).join(", ")}`);
  return JSON.stringify(action(JSON.parse(argv[1] || "{}")), null, 1);
};
