// The few Bun test matchers Saumil's tests use, on top of node:assert.
import assert from 'node:assert/strict'
export { test } from 'node:test'
const part = (a, e) => {
  if (e === null || typeof e !== 'object') return assert.deepEqual(a, e)
  if (Array.isArray(e)) assert.equal(a?.length, e.length)
  for (const k of Object.keys(e)) part(a?.[k], e[k])
}
export const expect = a => ({
  toBe: e => assert.equal(a, e), toEqual: e => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(e))),
  toMatchObject: e => part(a, e), toBeNull: () => assert.equal(a, null), toHaveLength: n => assert.equal(a.length, n),
  toBeCloseTo: (e, d = 2) => assert.ok(Math.abs(a - e) < 10 ** -d / 2, `${a} is not close to ${e}`),
  toBeGreaterThan: e => assert.ok(a > e), toBeLessThan: e => assert.ok(a < e), toContain: e => assert.ok(a.includes(e)),
  toBeUndefined: () => assert.equal(a, undefined), toBeDefined: () => assert.notEqual(a, undefined), toBeTruthy: () => assert.ok(a),
  toThrow: e => assert.throws(a, x => x.message.includes(e))
})
