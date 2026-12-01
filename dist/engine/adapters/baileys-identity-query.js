"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.phoneLidQuery = phoneLidQuery;
exports.lidOfPhone = lidOfPhone;
exports.queryLidPhone = queryLidPhone;
const wa_id_1 = require("../identity/wa-id");
const baileys_query_deadline_1 = require("./baileys-query-deadline");
function phoneLidQuery(library, phone) {
    return new library.USyncQuery()
        .withLIDProtocol()
        .withContext('background')
        .withUser(new library.USyncUser().withId(`${phone}@s.whatsapp.net`));
}
function lidOfPhone(result, phone) {
    const matches = result?.list.filter(row => (0, wa_id_1.parseWaId)(row.id).kind === 'user' && (0, wa_id_1.userPart)(row.id) === phone);
    const lid = matches?.length === 1 ? matches[0].lid : undefined;
    return typeof lid === 'string' && (0, wa_id_1.parseWaId)(lid).kind === 'lid' ? `${(0, wa_id_1.userPart)(lid)}@lid` : null;
}
async function queryLidPhone(socket, library, phone, lid, budgetMs) {
    const result = await (0, baileys_query_deadline_1.guardLookup)((0, baileys_query_deadline_1.withQueryDeadline)(socket.executeUSyncQuery(phoneLidQuery(library, phone)), budgetMs, 'WhatsApp did not answer the LID identity query in time'), 'The LID identity query');
    return lidOfPhone(result, phone) === `${lid}@lid`;
}
//# sourceMappingURL=baileys-identity-query.js.map