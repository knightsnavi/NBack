import test from 'node:test';
import assert from 'node:assert/strict';

const { loadBytes } = await import('../www/js/audio.js');

const bytes = n => new Uint8Array(n).buffer;
const response = (status, size) => ({ ok: status >= 200 && status < 300, status, arrayBuffer: async () => bytes(size) });

function env({ plain, ranged, xhr }) {
  const calls = [];
  return {
    calls,
    fetch: async (url, init) => {
      const kind = init && init.headers && init.headers.Range ? 'ranged' : 'plain';
      calls.push(kind);
      const answer = kind === 'ranged' ? ranged : plain;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    xhrBytes: async () => {
      calls.push('xhr');
      if (xhr instanceof Error) throw xhr;
      return xhr;
    },
  };
}

test('a normal response is used as it is, with one request', async () => {
  const e = env({ plain: response(200, 512) });
  assert.equal((await loadBytes('audio/C.mp3', e)).byteLength, 512);
  assert.deepEqual(e.calls, ['plain']);
});

test('iOS app: a media file answered without an HTTP status but with its bytes still loads', async () => {
  const e = env({ plain: response(0, 512) });
  assert.equal((await loadBytes('audio/C.mp3', e)).byteLength, 512);
  assert.deepEqual(e.calls, ['plain']);
});

test('iOS app: an empty or rejected plain request is retried as a byte range', async () => {
  for (const plain of [response(0, 0), new TypeError('Load failed')]) {
    const e = env({ plain, ranged: response(206, 512) });
    assert.equal((await loadBytes('audio/C.mp3', e)).byteLength, 512);
    assert.deepEqual(e.calls, ['plain', 'ranged']);
  }
});

test('XHR is the last way in, and a file that is really missing still fails', async () => {
  const viaXhr = env({ plain: response(0, 0), ranged: new TypeError('Load failed'), xhr: bytes(512) });
  assert.equal((await loadBytes('audio/C.mp3', viaXhr)).byteLength, 512);
  assert.deepEqual(viaXhr.calls, ['plain', 'ranged', 'xhr']);

  const missing = env({ plain: response(404, 9), ranged: response(404, 9), xhr: new Error('no data (404)') });
  await assert.rejects(loadBytes('audio/nope.mp3', missing), /no data/);
  assert.deepEqual(missing.calls, ['plain', 'ranged', 'xhr'], 'a 404 page is never mistaken for audio');
});
