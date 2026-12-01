"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.listLimitSchema = void 0;
const zod_1 = require("zod");
const paginate_1 = require("../../common/utils/paginate");
exports.listLimitSchema = zod_1.z
    .number()
    .int()
    .min(1)
    .max(paginate_1.DEFAULT_LIST_LIMIT)
    .optional()
    .describe(`Rows per call: ${paginate_1.DEFAULT_LIST_LIMIT} when omitted, which is also the most one call returns. ` +
    'A full page means there may be more rows; ask again with offset.');
//# sourceMappingURL=list-limit-schema.js.map