import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
const publicCards = page.match(/const cards=(\[[^\n]*?\]);/)?.[1];
assert.ok(publicCards, 'public card list');
const cardEntries = Array.from(publicCards.matchAll(
  /\{"?id"?:"([^"]+)",[^{}]*?"?project"?:"([^"]+)"\}/g
), ([, id, project]) => [id, project]);
const projectsByCard = new Map(cardEntries);
assert.equal(projectsByCard.size, cardEntries.length, 'no duplicate task IDs');
assert.equal(projectsByCard.size, 25, 'preserve the current public card inventory');
for (const id of ['PM-001','PM-002','PM-003','PM-004']) assert.equal(projectsByCard.get(id), 'Pocket Muslim');
assert.equal(projectsByCard.get('IG-004'), 'Inspire Gold');
assert.equal(projectsByCard.get('GD-001'), 'Golddepot');
assert.equal(projectsByCard.get('CM-001'), 'CRM');
assert.equal(projectsByCard.get('CRM-007'), 'CRM');
assert.equal(projectsByCard.get('HCO-003'), 'HCO · Halal Community');
assert.equal(projectsByCard.get('HCO-004'), 'HCO · Halal Community');
assert.equal(projectsByCard.get('HCO-005'), 'HCO · Halal Community');
assert.match(page, /id==="HCO-005"\)\{P\("HCO · Halal Community"\);B\(id\)\}/);
assert.match(page, /card\.id==="HCO-005"\?.*?src="\/akunya-hco-005\.webp"/);
assert.equal(readFileSync(new URL('../public/akunya-hco-005.webp', import.meta.url)).subarray(8, 12).toString(), 'WEBP');
assert.match(page, /id==="GD-001"\)\{P\("Golddepot"\);B\(id\)\}/);
assert.match(page, /id==="IG-002"\|\|id==="IG-003"\|\|id==="IG-004"/);
assert.match(page, /if\(!doneOnly\)\{P\("Alle Projekte"\);B\(""\);setArchiveExpanded\(false\);\}/);
assert.match(page, /archivePageSize=archiveColumns\*3/);
assert.match(page, /if\(pipelineIds.includes\(selected\)\)pageIds.add\(selected\)/);
assert.match(page, /id==="PM-001"\|\|id==="PM-002"\|\|id==="PM-003"/);
assert.match(page, /age>=0&&age<7\*24\*60\*60\*1000/);
assert.match(page, /task-new/);
assert.match(page, /Pripo-\/PIP-Widget.*Pocket-Muslim-Kreisel genannt/);
assert.match(page, /sichere Vorschau, kein Originalanhang/);
assert.match(page, /<MobileRemoveReference\/>/);
assert.match(page, /<MissingVehicleReference\/>/);
assert.match(page, /card\.id==="GD-001"\?.*?src="\/gd-001-golddepot\.svg"/);
assert.match(readFileSync(new URL('../public/gd-001-golddepot.svg', import.meta.url), 'utf8'), /Beträge ausgeblendet/);
console.log('Public card source regression checks passed (not a deployed-browser test).');
