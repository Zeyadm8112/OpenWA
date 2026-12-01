"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FOREIGN_TRANSACTION_WAIT_MS = exports.SHARED_CONNECTION_DIALECTS = void 0;
exports.awaitNoOpenTransaction = awaitNoOpenTransaction;
exports.selectOne = selectOne;
exports.sharedConnectionHeld = sharedConnectionHeld;
exports.holdSharedConnection = holdSharedConnection;
const async_hooks_1 = require("async_hooks");
const promises_1 = require("timers/promises");
exports.SHARED_CONNECTION_DIALECTS = new Set(['better-sqlite3', 'sqlite']);
exports.FOREIGN_TRANSACTION_WAIT_MS = 10_000;
const sharedConnectionOf = (dataSource) => dataSource.driver?.databaseConnection;
async function awaitNoOpenTransaction(dataSource, boundMs = exports.FOREIGN_TRANSACTION_WAIT_MS) {
    if (!exports.SHARED_CONNECTION_DIALECTS.has(dataSource.options.type))
        return true;
    const gate = gates.get(dataSource);
    if (gate)
        await admission(gate);
    const connection = sharedConnectionOf(dataSource);
    if (typeof connection?.inTransaction !== 'boolean')
        return true;
    const settleBy = Date.now() + boundMs;
    await (0, promises_1.setImmediate)();
    while (connection.inTransaction) {
        if (Date.now() >= settleBy)
            return false;
        await (0, promises_1.setTimeout)(5);
    }
    return true;
}
function selectOne(dataSource) {
    const gate = gates.get(dataSource);
    if (!gate)
        return dataSource.query('SELECT 1');
    return new Promise(resolve => resolve(gate.connection.prepare?.('SELECT 1').get()));
}
const HELD_METHODS = ['query', 'startTransaction', 'connect'];
const OPEN_TRANSACTION_TURNS = 50;
const gates = new WeakMap();
const holder = new async_hooks_1.AsyncLocalStorage();
const closedHolds = new Set();
function sharedConnectionHeld() {
    return closedHolds.size > 0 ? Promise.all(closedHolds).then(() => undefined) : undefined;
}
const transactionOpen = (gate) => gate.connection.inTransaction === true || gate.runner.isTransactionActive;
function admission(gate) {
    const token = holder.getStore();
    if (token === gate.restoreToken)
        return Promise.reject(new Error('the restore must use its own connection'));
    if (token === gate.ownerToken || gate.passing || (gate.released && transactionOpen(gate)))
        return undefined;
    return new Promise(resolve => gate.queue.push(resolve));
}
async function holdSharedConnection(dataSource, boundMs = exports.FOREIGN_TRANSACTION_WAIT_MS) {
    const settleBy = Date.now() + boundMs;
    for (;;) {
        const hold = await new Promise(resolve => globalThis.setImmediate(() => resolve(tryHold(dataSource))));
        if (hold || Date.now() >= settleBy)
            return hold;
        await (0, promises_1.setTimeout)(5);
    }
}
function tryHold(dataSource) {
    const connection = sharedConnectionOf(dataSource);
    const runner = dataSource.createQueryRunner();
    if (gates.has(dataSource) || connection?.inTransaction !== false || runner.isTransactionActive)
        return undefined;
    const gate = {
        runner,
        connection,
        queue: [],
        released: false,
        passing: false,
        waitedTurns: 0,
        restoreToken: {},
        ownerToken: {},
    };
    const target = runner;
    const previous = HELD_METHODS.map(name => [name, Object.getOwnPropertyDescriptor(runner, name)]);
    for (const name of HELD_METHODS) {
        const original = target[name];
        target[name] = (...args) => {
            const turn = admission(gate);
            return turn ? turn.then(() => original.apply(runner, args)) : original.apply(runner, args);
        };
    }
    gates.set(dataSource, gate);
    let opened = () => undefined;
    const closed = new Promise(resolve => (opened = resolve));
    closedHolds.add(closed);
    const nextTurn = () => {
        if (transactionOpen(gate) && gate.waitedTurns < OPEN_TRANSACTION_TURNS) {
            gate.waitedTurns++;
            globalThis.setImmediate(nextTurn);
            return;
        }
        gate.waitedTurns = 0;
        const next = gate.queue.shift();
        if (!next) {
            for (const [name, descriptor] of previous) {
                if (descriptor)
                    Object.defineProperty(runner, name, descriptor);
                else
                    delete target[name];
            }
            gates.delete(dataSource);
            return;
        }
        gate.passing = true;
        next();
        queueMicrotask(() => process.nextTick(() => {
            gate.passing = false;
            globalThis.setImmediate(nextTurn);
        }));
    };
    return {
        asRestore: work => holder.run(gate.restoreToken, work),
        asOwner: work => holder.run(gate.ownerToken, work),
        release: () => {
            if (gate.released)
                return;
            gate.released = true;
            closedHolds.delete(closed);
            opened();
            globalThis.setImmediate(nextTurn);
        },
    };
}
//# sourceMappingURL=shared-connection.js.map