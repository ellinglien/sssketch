import { join } from 'node:path'
import { app } from 'electron'

/** Where the native engine (and the macOS-only x86_64 bridge) live, dev and packaged. On macOS
 * they are .app bundles (juce_add_gui_app); on Windows a bare .exe beside its artefacts folder,
 * and there is no bridge (it exists only to run Intel plugins under Rosetta). electron-builder.yml
 * copies each build output to the packaged path used here. */
function inBuild(dir: string, name: string): string {
  return process.platform === 'win32'
    ? `${dir}/${name}.exe`
    : `${dir}/${name}.app/Contents/MacOS/${name}`
}

export function defaultBinaryPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, inBuild('native-engine', 'sssketch-engine'))
    : join(
        app.getAppPath(),
        inBuild('native-engine/build/sssketch_engine_artefacts', 'sssketch-engine')
      )
}

/** '' on Windows: callers check existsSync, and a missing bridge already means "no bridging". */
export function defaultBridgeBinaryPath(): string {
  if (process.platform === 'win32') return ''
  return app.isPackaged
    ? join(process.resourcesPath, inBuild('native-engine-bridge', 'sssketch-bridge'))
    : join(
        app.getAppPath(),
        inBuild('native-engine-bridge/build/sssketch_bridge_artefacts', 'sssketch-bridge')
      )
}
