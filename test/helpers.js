import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const example = (name) => fs.readFileSync(path.join(root, 'examples', `${name}.plainform.yaml`), 'utf8');

// Wrap components in a minimal one-page form so each test shows only what it is about.
export function formWith(components, { action = '        label: Send', extra = '' } = {}) {
  const comps = components.split('\n').map((l) => (l ? `            ${l}` : l)).join('\n');
  return `plainform: 1.0

form:
  id: t
  title: T
  page:
    - page_id: p1
      section:
        - section_id: s1
          component:
${comps}
      action:
${action}
${extra}`;
}

export const messages = (result, level) =>
  result.issues.filter((i) => !level || i.level === level).map((i) => i.message);
