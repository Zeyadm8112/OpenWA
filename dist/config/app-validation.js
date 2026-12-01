"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GlobalValidationPipe = exports.BodyWidthPipe = exports.NulBodyPipe = exports.GLOBAL_VALIDATION_OPTIONS = void 0;
exports.applyGlobalValidation = applyGlobalValidation;
const common_1 = require("@nestjs/common");
const bootstrap_security_1 = require("./bootstrap-security");
const no_nul_character_1 = require("../common/validation/no-nul-character");
const body_width_1 = require("../common/validation/body-width");
const import_data_dto_1 = require("../modules/infra/dto/import-data.dto");
exports.GLOBAL_VALIDATION_OPTIONS = {
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
};
class NulBodyPipe {
    transform(value, { type, metatype }) {
        if (type === 'body' && metatype !== import_data_dto_1.ImportDataDto && (0, no_nul_character_1.containsNul)(value)) {
            throw new common_1.BadRequestException('Request body must not contain a NUL character');
        }
        return value;
    }
}
exports.NulBodyPipe = NulBodyPipe;
const NOT_A_DTO = [String, Boolean, Number, Array, Object, Buffer, Date];
class BodyWidthPipe {
    transform(value, { type, metatype }) {
        if (type !== 'body' || !metatype || NOT_A_DTO.includes(metatype))
            return value;
        const exceeded = metatype === import_data_dto_1.ImportDataDto
            ? (0, body_width_1.exceededBodyWidth)(value, {
                maxArrayLength: Infinity,
                maxEntries: Infinity,
                maxObjectKeys: body_width_1.MAX_BODY_OBJECT_KEYS,
            })
            : (0, body_width_1.exceededBodyWidth)(value);
        if (exceeded)
            throw new common_1.BadRequestException(body_width_1.BODY_WIDTH_MESSAGES[exceeded]);
        return value;
    }
}
exports.BodyWidthPipe = BodyWidthPipe;
const holdsOwnToString = (value) => typeof value === 'object' &&
    value !== null &&
    ((!Array.isArray(value) && Object.hasOwn(value, 'toString')) || Object.values(value).some(holdsOwnToString));
const isPlainObject = (value) => typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
class GlobalValidationPipe extends common_1.ValidationPipe {
    async transform(value, metadata) {
        const tables = metadata.metatype === import_data_dto_1.ImportDataDto && isPlainObject(value) ? value.tables : undefined;
        const input = isPlainObject(tables) ? { ...value, tables: {} } : value;
        try {
            const result = await super.transform(input, metadata);
            if (input !== value)
                result.tables = tables;
            return result;
        }
        catch (error) {
            if (error instanceof TypeError && holdsOwnToString(input)) {
                throw new common_1.BadRequestException(`Request ${metadata.type === 'custom' ? 'input' : metadata.type} holds a value of the wrong type`);
            }
            throw error;
        }
    }
}
exports.GlobalValidationPipe = GlobalValidationPipe;
function applyGlobalValidation(app) {
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new BodyWidthPipe(), new GlobalValidationPipe({
        ...exports.GLOBAL_VALIDATION_OPTIONS,
        disableErrorMessages: !(0, bootstrap_security_1.isValidationErrorDetailEnabled)(process.env.VALIDATION_ERROR_DETAIL, process.env.NODE_ENV),
    }), new NulBodyPipe());
}
//# sourceMappingURL=app-validation.js.map