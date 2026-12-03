const INSTALLED = "/Applications/Unelora.app";

/** macOS runs a quarantined app that was never moved in Finder from a read-only AppTranslocation mount. */
export function updatesBlockedByLocation(execPath) {
  return execPath.includes("/AppTranslocation/") || execPath.startsWith("/Volumes/");
}

/** "moved" means Electron is quitting to relaunch from Applications; every other answer lets this launch go on. */
export async function offerWritableLocation({ platform, packaged, hidden, execPath, exists, app, dialog, shell, t, log }) {
  if (platform !== "darwin" || !packaged || hidden || !updatesBlockedByLocation(execPath)) return "fine";
  const installed = exists(INSTALLED);
  const { response } = await dialog.showMessageBox({
    type: "warning",
    message: t("native.update.location.title"),
    detail: t(installed ? "native.update.location.installed" : "native.update.location.move"),
    buttons: [t(installed ? "native.update.location.show" : "native.update.location.moveButton"), t("native.update.notNow")],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return "declined";
  if (installed) {
    shell.showItemInFolder(INSTALLED);
    return "shown";
  }
  try {
    return app.moveToApplicationsFolder({ conflictHandler: () => false }) ? "moved" : "declined";
  } catch (error) {
    log(`could not move to Applications: ${error?.message ?? error}`);
    return "failed";
  }
}
