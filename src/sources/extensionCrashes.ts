/**
 * Extensions that crashed on their own.
 *
 * The native side keeps the app running when it can (`ExtensionCrashGuard`) and
 * remembers which extension it was. Its sources count as failing until they
 * work again, so nothing opens on them by default. One that did close the app
 * is known here on the next launch.
 */
import { getEngine } from '../engine';
import { recordSourceResult } from './sourceHealth';
import { refreshSources } from './sourcesStore';

/** Marks the sources of extensions that crashed; returns those that closed the app. */
async function collectCrashes(): Promise<ReadonlySet<string>> {
  const closedTheApp = new Set<string>();
  const crashes = await getEngine().takeExtensionCrashes();
  // The usual launch: nothing to report, and no wait for the source list.
  if (crashes.length === 0) return closedTheApp;
  for (const source of await refreshSources()) {
    const own = crashes.filter(c => c.pkg === source.extensionPkg);
    if (own.length === 0) continue;
    recordSourceResult(source.id, false);
    if (own.some(c => c.fatal)) closedTheApp.add(source.id);
  }
  return closedTheApp;
}

const lastRun = collectCrashes().catch(() => new Set<string>());

getEngine().onExtensionCrash(() => {
  collectCrashes().catch(() => {});
});

/** Ids of sources whose extension closed the app in its last run. */
export function sourcesThatClosedTheApp(): Promise<ReadonlySet<string>> {
  return lastRun;
}
