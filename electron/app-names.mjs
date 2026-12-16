/** Windows reports a window by its program file, which is not the name anyone says. */
const PROGRAMS = {
  applicationframehost: [], calculatorapp: ["Calculadora", "Calculator"], chrome: ["Google Chrome", "Chrome"], excel: ["Excel", "Microsoft Excel"],
  explorer: ["Explorador de archivos", "File Explorer"], firefox: ["Firefox"], mspaint: ["Paint"], msedge: ["Microsoft Edge", "Edge"], "ms-teams": ["Teams", "Microsoft Teams"],
  notepad: ["Bloc de notas", "Notepad"], olk: ["Outlook"], outlook: ["Outlook", "Microsoft Outlook"], powerpnt: ["PowerPoint", "Microsoft PowerPoint"],
  systemsettings: ["Configuración", "Settings"], taskmgr: ["Administrador de tareas", "Task Manager"], windowsterminal: ["Terminal", "Windows Terminal"], winword: ["Word", "Microsoft Word"],
};

const program = (app) => /^(.+)\.exe$/iu.exec(app)?.[1];

function names(app) {
  const file = program(app);
  if (file === undefined) return [app];
  const key = file.toLowerCase();
  return [...(Object.hasOwn(PROGRAMS, key) ? PROGRAMS[key] : []), file, app];
}

/** The name of an app to say to a person. */
export const appLabel = (app) => names(app)[0];

/** Every name the apps of these windows go by, for installedApp; `id` is the name the window list uses. */
export const openApps = (windows) => [...new Set(windows.map((one) => one.app_name))].filter(Boolean).flatMap((id) => names(id).map((name) => ({ name, id })));

export const isUnelora = (app) => (program(app) ?? app).toLowerCase() === "unelora";
