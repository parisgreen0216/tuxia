import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { belongsToDownloadRequest } from '../src/renderer/download-progress-scope.js';

test('仅当前采集的下载和本地缩略图事件可更新界面', () => {
  assert.equal(belongsToDownloadRequest({ jobId: 'old', state: 'downloaded' }, 'new'), false);
  assert.equal(belongsToDownloadRequest({ requestId: 'old', state: 'gallery-thumbnail' }, 'new'), false);
  assert.equal(belongsToDownloadRequest({ jobId: 'new' }, 'new'), true);
  assert.equal(belongsToDownloadRequest({ requestId: 'new', jobId: 'inner-row' }, 'new'), true);
  assert.equal(belongsToDownloadRequest({ jobId: 'new' }, null), false);
});
