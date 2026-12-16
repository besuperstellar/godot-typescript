// Detects Godot export log lines indicating that the export omitted the TypeScript extension.
// Godot exits 0 even when the exporting editor fails to load typescript.gdextension (dropping every
// script), when our web export plugin logs "typescript web export:", or when a threaded web export
// warns 'No "wasm32" library found'.

export const LOAD_EXPLANATION =
  'the editor exporting this could not load the TypeScript script language (addons/typescript): ' +
  "Godot leaves every script out of such an export. The exporting editor needs this computer's own " +
  "library in addons/typescript/bin, from the extension's release: typescript.gdextension lists macOS " +
  'arm64, Linux x86_64 and Android arm64.'

export const WEB_EXPLANATION =
  "the web export left the TypeScript script language out: read the line above (the extension's " +
  'docs/game-setup.md, "Export for the web").'

export function typescriptLoadFailure(lines: Iterable<string>): string | null {
  for (const line of lines) {
    if (line.includes('Error loading extension') && line.includes('typescript.gdextension')) {
      return line
    }
  }
  return null
}

export function typescriptWebFailure(lines: Iterable<string>): string | null {
  for (const line of lines) {
    if (
      line.includes('typescript web export:') ||
      (line.includes('No "wasm32" library found') && line.includes('typescript'))
    ) {
      return line
    }
  }
  return null
}
