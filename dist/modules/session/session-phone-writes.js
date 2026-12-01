"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PhoneWrites = void 0;
const noop = () => undefined;
const PHONE_WRITE_WAIT_MS = 5_000;
const MAX_READ_ATTEMPTS = 3;
class PhoneWrites {
    tails = new Map();
    issued = new Map();
    run(id, write) {
        const previous = this.tails.get(id);
        let expire;
        const limit = new Promise(resolve => (expire = resolve));
        let timer;
        const begin = () => {
            const started = write();
            timer = setTimeout(expire, PHONE_WRITE_WAIT_MS);
            timer.unref();
            return started;
        };
        const result = previous ? previous.then(begin) : begin();
        const answered = result.then(noop, noop);
        const tail = Promise.race([answered, limit]).then(() => clearTimeout(timer));
        this.tails.set(id, tail);
        this.issued.set(id, (this.issued.get(id) ?? 0) + 1);
        void tail.then(() => {
            if (this.tails.get(id) === tail)
                this.tails.delete(id);
        });
        return result;
    }
    forget(id) {
        this.tails.delete(id);
        this.issued.delete(id);
    }
    hasPending(id) {
        return this.tails.has(id);
    }
    mark(id) {
        return this.issued.get(id) ?? 0;
    }
    overlapped(id, mark) {
        return this.tails.has(id) || (this.issued.get(id) ?? 0) !== mark;
    }
    async readSettled(id, read) {
        let timer;
        const late = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`The phone writes of session ${id} were not answered in ${PHONE_WRITE_WAIT_MS} ms`)), PHONE_WRITE_WAIT_MS);
            timer.unref();
        });
        late.catch(noop);
        try {
            for (let attempt = 0; attempt < MAX_READ_ATTEMPTS; attempt++) {
                for (let pending = this.tails.get(id); pending; pending = this.tails.get(id)) {
                    await Promise.race([pending, late]);
                }
                const mark = this.mark(id);
                const value = await read();
                if (!this.overlapped(id, mark))
                    return value;
            }
            throw new Error(`The phone of session ${id} was written again while its row was read`);
        }
        finally {
            clearTimeout(timer);
        }
    }
}
exports.PhoneWrites = PhoneWrites;
//# sourceMappingURL=session-phone-writes.js.map