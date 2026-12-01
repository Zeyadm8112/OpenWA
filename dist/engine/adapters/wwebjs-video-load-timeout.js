"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.noteVideoLoadTimeout = noteVideoLoadTimeout;
const engine_page_error_1 = require("../../common/errors/engine-page.error");
function readVideoLoadConditions() {
    return {
        visibility: document.visibilityState,
        h264Aac: document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"'),
    };
}
async function logVideoLoadConditions(host) {
    try {
        const client = host.getClient();
        const [page, browser] = await Promise.all([
            client.pupPage.evaluate(readVideoLoadConditions),
            client.pupBrowser.version(),
        ]);
        host.logger.warn('WhatsApp Web timed out loading a video. See docs/12-troubleshooting-faq.md.', {
            sessionId: host.config.sessionId,
            action: 'video_load_timeout',
            pageVisibility: page.visibility,
            h264Aac: page.h264Aac,
            browser,
        });
    }
    catch {
    }
}
function noteVideoLoadTimeout(host, error, mimetype) {
    if (error instanceof engine_page_error_1.EnginePageError &&
        error.getResponse().pageError.name === 'TimeoutError' &&
        /^video\//.test(mimetype)) {
        void logVideoLoadConditions(host);
    }
}
//# sourceMappingURL=wwebjs-video-load-timeout.js.map