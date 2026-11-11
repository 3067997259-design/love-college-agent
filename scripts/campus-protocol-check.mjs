import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const python = process.env.LCA_TEST_PYTHON
if (!python) throw new Error('Set LCA_TEST_PYTHON to a local Python 3 interpreter; no Student Hub checkout is needed')
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
delete env.LCA_TEST_STUDENT_HUB_ROOT
const result = spawnSync(python, ['-B', resolve(import.meta.dirname, 'fixtures/campus-facade-tests.py'), '--protocol-only'], { env, stdio: 'inherit', windowsHide: true, timeout: 30000 })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
