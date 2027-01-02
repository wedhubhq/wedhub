import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const onboardingSrc = fs.readFileSync(path.join(root, 'src/pages/onboarding.js'), 'utf8');
const storeSrc = fs.readFileSync(path.join(root, 'src/services/store.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(root, 'styles/main.css'), 'utf8');

test('onboarding.js locks non-invited new studio creators to Studio Manager with Selected badge', () => {
  assert.doesNotMatch(onboardingSrc, /data-role-pick="studio_editor"/);
  assert.match(onboardingSrc, /ob-role-pick ob-role-locked is-selected/);
  assert.match(onboardingSrc, /Studio Manager/);
  assert.match(onboardingSrc, /Creator &amp; owner of this studio workspace — invite editors after setup\./);
  assert.match(onboardingSrc, /if \(!isInvited && draft\.workspaceType === 'studio'\) draft\.role = 'studio_admin';/);
  assert.match(onboardingSrc, /ob-card-head/);
  assert.match(onboardingSrc, /Selected ✓/);
});

test('onboarding.js preserves invited role alert branch', () => {
  assert.match(onboardingSrc, /You’ve been invited to join/);
  assert.match(onboardingSrc, /if \(r === 'studio_editor'\) return 'Studio Editor';/);
});

test('store.js completeOnboarding forces studio_admin when not invited on studio_trial', () => {
  const start = storeSrc.indexOf('async completeOnboarding(');
  const end = storeSrc.indexOf('resetToPublicLanding(', start);
  const fnBody = storeSrc.slice(start, end);
  assert.match(fnBody, /const allowedRole = isInvited\s*\?\s*pendingInvite\?\.role \|\| this\.state\.user\.role \|\| 'studio_editor'\s*:\s*allowedPlan === 'studio_trial'\s*\?\s*'studio_admin'\s*:\s*'individual_editor';/);
  assert.match(fnBody, /p_studio_role:\s*isInvited \? allowedRole : 'studio_admin'/);
  assert.match(fnBody, /role:\s*rpcRes\?\.role \|\| allowedRole/);
});

test('styles/main.css defines #FAC741 selected styling for onboarding cards scoped under body:not(.review-body)', () => {
  assert.match(cssSrc, /:root\[data-theme='dark'\] body:not\(\.review-body\) \.ob-role-pick\.is-selected[\s\S]*?border-color:\s*#FAC741\s*!important;/);
  assert.match(cssSrc, /:root\[data-theme='light'\] body:not\(\.review-body\) \.ob-role-pick\.is-selected[\s\S]*?border-color:\s*#FAC741\s*!important;/);
  assert.match(cssSrc, /:root\[data-theme='dark'\] body:not\(\.review-body\) \.ob-role-pick\.is-selected \.mini-tag--repeat[\s\S]*?color:\s*#FAC741\s*!important;/);
  assert.match(cssSrc, /:root\[data-theme='light'\] body:not\(\.review-body\) \.ob-role-pick\.is-selected \.mini-tag--repeat[\s\S]*?color:\s*#8A6100\s*!important;/);
});
