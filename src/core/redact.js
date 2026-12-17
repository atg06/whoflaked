// One redactor for everything that can reach a report, a PR comment, MCP output
// or a suggested fix. The implementation lives in runners/fingerprint-js.cjs
// (plain CommonJS, so the Jest setup file can use it inside Jest's sandbox);
// the Python plugin has an equivalent (_redact_text in whoflaked_pytest.py).
import { createRequire } from 'node:module';

const impl = createRequire(import.meta.url)('../runners/fingerprint-js.cjs');

export const HIDDEN = impl.HIDDEN;
export const isSensitiveName = impl.isSensitiveName;
export const redactText = impl.redactText;
export const redactValue = impl.redactValue;
export const redactName = impl.redactName;
export const isHidden = impl.isHidden;
