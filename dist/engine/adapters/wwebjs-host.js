"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.requireClient = requireClient;
exports.navigationsSeen = navigationsSeen;
exports.rethrowIfNavigation = rethrowIfNavigation;
exports.endsPageRead = endsPageRead;
exports.throwIfNavigatedSince = throwIfNavigatedSince;
exports.withPage = withPage;
exports.withPageWrite = withPageWrite;
exports.reportPageDeath = reportPageDeath;
const engine_not_ready_error_1 = require("../../common/errors/engine-not-ready.error");
const engine_page_reloading_error_1 = require("../../common/errors/engine-page-reloading.error");
const engine_transport_error_1 = require("../../common/errors/engine-transport.error");
const wwebjs_lifecycle_1 = require("./wwebjs-lifecycle");
function requireClient(host) {
    const client = host.getClient();
    if (!client)
        throw new engine_not_ready_error_1.EngineNotReadyError();
    return client;
}
function navigationsSeen(host) {
    return host.navigationCount?.() ?? 0;
}
function rethrowIfNavigation(host, error, since) {
    if ((0, wwebjs_lifecycle_1.isNavigationError)(error, navigationsSeen(host) !== since) && !host.isPageTransportError(error))
        throw new engine_page_reloading_error_1.EnginePageReloadingError();
}
function endsPageRead(host, error, since) {
    return host.isPageTransportError(error) || (0, wwebjs_lifecycle_1.isNavigationError)(error, navigationsSeen(host) !== since);
}
function throwIfNavigatedSince(host, since) {
    if (navigationsSeen(host) !== since)
        throw new engine_page_reloading_error_1.EnginePageReloadingError();
}
async function withPage(host, context, op) {
    const since = navigationsSeen(host);
    try {
        return await op();
    }
    catch (error) {
        rethrowIfNavigation(host, error, since);
        if (host.isPageTransportError(error)) {
            host.reportIfPageTransportError(error, context);
            throw new engine_transport_error_1.EngineTransportError(`Transport died during ${context}`);
        }
        throw error;
    }
}
async function withPageWrite(host, context, op) {
    try {
        return await withPage(host, context, op);
    }
    catch (error) {
        if ((0, wwebjs_lifecycle_1.isProtocolTimeout)(error)) {
            throw new engine_transport_error_1.EngineTransportError(`WhatsApp Web did not answer in time during ${context}`);
        }
        throw error;
    }
}
async function reportPageDeath(host, context, op) {
    try {
        return await op();
    }
    catch (error) {
        host.reportIfPageTransportError(error, context);
        const mapped = (0, wwebjs_lifecycle_1.toCapturedPageError)(error);
        if (mapped !== error) {
            host.logger.warn(`WhatsApp Web threw during ${context}`, {
                sessionId: host.config.sessionId,
                cause: error.message,
            });
        }
        throw mapped;
    }
}
//# sourceMappingURL=wwebjs-host.js.map