// Separate from check.ts because import.meta.main is undefined before Node 24.2.
import { CheckFailed, checkExports } from './check.ts'

try {
  await checkExports()
} catch (error) {
  if (!(error instanceof CheckFailed)) throw error
  process.exitCode = 1
}
