"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PluginLifecycle = exports.PluginInstanceSanitizationError = void 0;
exports.getBuiltInBaseConfig = getBuiltInBaseConfig;
exports.updatePluginConfigDurable = updatePluginConfigDurable;
const plugin_interfaces_1 = require("./plugin.interfaces");
const search_provider_registration_util_1 = require("./search-provider-registration.util");
const plugin_paths_1 = require("./plugin-paths");
const plugin_uninstaller_1 = require("./plugin-uninstaller");
const plugin_activation_1 = require("./plugin-activation");
const builtInBaseByPlugin = new WeakMap();
const activeLifecycles = new Set();
class PluginInstanceSanitizationError extends Error {
    constructor(pluginId, cause) {
        super(`Failed to sanitize plugin instances for ${pluginId} before redirecting base host: ${cause instanceof Error ? cause.message : String(cause)}`);
        this.name = 'PluginInstanceSanitizationError';
    }
}
exports.PluginInstanceSanitizationError = PluginInstanceSanitizationError;
function getBuiltInBaseConfig(plugin) {
    return builtInBaseByPlugin.get(plugin);
}
async function updatePluginConfigDurable(plugin, config, opts) {
    for (const ref of activeLifecycles) {
        const lifecycle = ref.deref();
        if (!lifecycle) {
            activeLifecycles.delete(ref);
            continue;
        }
        if (lifecycle.ownsPlugin(plugin)) {
            await lifecycle.updatePluginConfigDurable(plugin.manifest.id, config, opts);
            return true;
        }
    }
    return false;
}
class PluginLifecycle {
    logger;
    configService;
    hookManager;
    pluginStorage;
    capabilities;
    sandboxBridge;
    hostServices;
    ensureRegistryEntry;
    plugins;
    sandboxHosts;
    lastSandboxHookError;
    pluginsDir;
    enabling = new Set();
    disabling = new Map();
    builtInBase = new Map();
    constructor(logger, configService, hookManager, pluginStorage, capabilities, sandboxBridge, hostServices, ensureRegistryEntry, plugins, sandboxHosts, lastSandboxHookError, pluginsDir) {
        this.logger = logger;
        this.configService = configService;
        this.hookManager = hookManager;
        this.pluginStorage = pluginStorage;
        this.capabilities = capabilities;
        this.sandboxBridge = sandboxBridge;
        this.hostServices = hostServices;
        this.ensureRegistryEntry = ensureRegistryEntry;
        this.plugins = plugins;
        this.sandboxHosts = sandboxHosts;
        this.lastSandboxHookError = lastSandboxHookError;
        this.pluginsDir = pluginsDir;
        activeLifecycles.add(new WeakRef(this));
    }
    ownsPlugin(plugin) {
        return this.plugins.get(plugin.manifest.id) === plugin;
    }
    async enablePlugin(pluginId) {
        const plugin = this.plugins.get(pluginId);
        if (!plugin) {
            throw new Error(`Plugin ${pluginId} not found`);
        }
        if (plugin.status === plugin_interfaces_1.PluginStatus.ENABLED) {
            return;
        }
        if (plugin.manifest.type === plugin_interfaces_1.PluginType.ENGINE) {
            const activeEngine = this.configService.get('engine.type') ?? 'whatsapp-web.js';
            if (pluginId !== activeEngine) {
                throw new Error(`Engine "${pluginId}" is not the active engine ("${activeEngine}"). Set engine.type and restart to switch engines.`);
            }
        }
        if (this.enabling.has(pluginId)) {
            throw new Error(`Plugin ${pluginId} is already being enabled`);
        }
        this.enabling.add(pluginId);
        const retainPriorShims = plugin.builtIn === false && plugin.status === plugin_interfaces_1.PluginStatus.ERROR && this.hookManager.isPreEgressFailClosed();
        const priorHookIds = retainPriorShims ? this.hookManager.getPluginHookIds(pluginId) : new Set();
        try {
            if (plugin.builtIn === false) {
                await this.sandboxBridge.enableSandboxed(pluginId, plugin, {
                    preserveExistingHooks: priorHookIds.size > 0,
                });
            }
            else {
                await this.enableInProcess(pluginId, plugin);
            }
            plugin.status = plugin_interfaces_1.PluginStatus.ENABLED;
            plugin.enabledAt = new Date();
            plugin.error = undefined;
            if (priorHookIds.size > 0) {
                this.hookManager.unregisterPluginHookIds(pluginId, priorHookIds);
            }
            this.pluginStorage.setPluginStatus(pluginId, plugin_interfaces_1.PluginStatus.ENABLED);
            this.logger.log(`Plugin enabled: ${plugin.manifest.name}`, {
                pluginId,
                action: 'plugin_enabled',
            });
        }
        catch (error) {
            plugin.status = plugin_interfaces_1.PluginStatus.ERROR;
            plugin.error = error instanceof Error ? error.message : String(error);
            this.pluginStorage.setPluginStatus(pluginId, plugin_interfaces_1.PluginStatus.ERROR);
            this.hookManager.unregisterPluginHooksNotIn(pluginId, priorHookIds);
            throw error;
        }
        finally {
            this.enabling.delete(pluginId);
        }
    }
    async disablePlugin(pluginId, opts) {
        const plugin = this.plugins.get(pluginId);
        if (!plugin) {
            throw new Error(`Plugin ${pluginId} not found`);
        }
        if (plugin.status !== plugin_interfaces_1.PluginStatus.ENABLED && plugin.status !== plugin_interfaces_1.PluginStatus.ERROR) {
            return;
        }
        const inFlight = this.disabling.get(pluginId);
        if (inFlight) {
            return inFlight;
        }
        const disabling = this.teardown(pluginId, plugin, opts).finally(() => this.disabling.delete(pluginId));
        this.disabling.set(pluginId, disabling);
        return disabling;
    }
    async teardown(pluginId, plugin, opts) {
        const wasEnabled = plugin.status === plugin_interfaces_1.PluginStatus.ENABLED;
        try {
            const host = this.sandboxHosts.get(pluginId);
            if (host) {
                await this.sandboxBridge.teardownSandboxed(pluginId, host, opts);
            }
            else if (wasEnabled) {
                const context = this.capabilities.createPluginContext(plugin);
                if (plugin.instance?.onDisable) {
                    await plugin.instance.onDisable(context);
                }
            }
            this.hookManager.unregisterPlugin(pluginId);
            (0, search_provider_registration_util_1.unregisterPluginSearchProvider)(this.hostServices.getSearchRegistryPort(), pluginId);
            plugin.status = plugin_interfaces_1.PluginStatus.DISABLED;
            plugin.error = undefined;
            this.pluginStorage.setPluginStatus(pluginId, plugin_interfaces_1.PluginStatus.DISABLED);
            this.lastSandboxHookError.delete(pluginId);
            this.logger.log(`Plugin disabled: ${plugin.manifest.name}`, {
                pluginId,
                action: 'plugin_disabled',
            });
        }
        catch (error) {
            plugin.status = plugin_interfaces_1.PluginStatus.ERROR;
            plugin.error = error instanceof Error ? error.message : String(error);
            throw error;
        }
    }
    async unloadPlugin(pluginId) {
        const plugin = this.plugins.get(pluginId);
        if (!plugin) {
            throw new Error(`Plugin ${pluginId} not found`);
        }
        if (plugin.status === plugin_interfaces_1.PluginStatus.ENABLED || plugin.status === plugin_interfaces_1.PluginStatus.ERROR) {
            await this.disablePlugin(pluginId, { unload: true });
        }
        this.hookManager.unregisterPlugin(pluginId);
        if (plugin.instance?.onUnload) {
            const context = this.capabilities.createPluginContext(plugin);
            await plugin.instance.onUnload(context);
        }
        this.plugins.delete(pluginId);
        this.logger.log(`Plugin unloaded: ${plugin.manifest.name}`, {
            pluginId,
            action: 'plugin_unloaded',
        });
    }
    planConfigUpdate(plugin, pluginId, config) {
        const base = this.builtInBase.get(pluginId);
        const previousEffective = plugin.config;
        const previous = (0, plugin_activation_1.restorableConfig)(this.pluginStorage.getPluginConfig(pluginId) ?? {}, config, plugin.manifest, base, {
            nullRevertsToBeneath: Boolean(base),
        }) ?? {};
        const stored = base ? (0, plugin_activation_1.deepMerge)(previous, config, true) : { ...previous, ...config };
        const current = (0, plugin_activation_1.restorableConfig)(previousEffective, config, plugin.manifest) ?? {};
        const nextConfig = base
            ? (0, plugin_activation_1.deepMerge)((0, plugin_activation_1.restorableConfig)(base, stored, plugin.manifest) ?? {}, stored)
            : { ...current, ...config };
        const redirected = (0, plugin_activation_1.redirectedHostKeys)(previousEffective, nextConfig, plugin.manifest);
        const nextSessionConfig = (0, plugin_activation_1.sanitizeSessionConfigsForBaseRedirect)(plugin.sessionConfig, previousEffective, nextConfig, plugin.manifest);
        return { previousEffective, stored, nextConfig, redirected, nextSessionConfig };
    }
    commitPlannedConfigUpdate(plugin, pluginId, plan, opts) {
        if (plan.nextSessionConfig !== undefined) {
            this.pluginStorage.setPluginConfigAndSessionConfig(pluginId, plan.stored, plan.nextSessionConfig, opts);
            plugin.sessionConfig = plan.nextSessionConfig;
        }
        else {
            this.pluginStorage.setPluginConfig(pluginId, plan.stored, opts);
        }
        plugin.config = plan.nextConfig;
        if (plugin.status === plugin_interfaces_1.PluginStatus.ENABLED) {
            const sandboxHost = this.sandboxHosts.get(pluginId);
            if (sandboxHost) {
                sandboxHost.sendConfigChange(plugin.config);
            }
            else if (plugin.instance?.onConfigChange) {
                const context = this.capabilities.createPluginContext(plugin);
                void plugin.instance.onConfigChange(context, plugin.config);
            }
        }
        this.logger.debug(`Plugin config updated: ${pluginId}`, {
            pluginId,
            action: 'plugin_config_updated',
        });
    }
    getPluginInstancePortOrUndefined() {
        try {
            return this.hostServices.getPluginInstancePort();
        }
        catch {
            return undefined;
        }
    }
    updatePluginConfig(pluginId, config, opts) {
        const plugin = this.plugins.get(pluginId);
        if (!plugin) {
            throw new Error(`Plugin ${pluginId} not found`);
        }
        (0, plugin_uninstaller_1.assertNotUninstalling)(pluginId, plugin);
        const plan = this.planConfigUpdate(plugin, pluginId, config);
        this.commitPlannedConfigUpdate(plugin, pluginId, plan, opts);
        if (plan.redirected.length > 0) {
            this.sanitizeInstancesAfterBaseRedirect(pluginId, plan.previousEffective, plan.nextConfig, plugin.manifest);
        }
    }
    async updatePluginConfigDurable(pluginId, config, opts) {
        let plugin = this.plugins.get(pluginId);
        if (!plugin) {
            throw new Error(`Plugin ${pluginId} not found`);
        }
        (0, plugin_uninstaller_1.assertNotUninstalling)(pluginId, plugin);
        const sanitizedKeys = new Set();
        let plan = this.planConfigUpdate(plugin, pluginId, config);
        while (plan.redirected.some(key => !sanitizedKeys.has(key))) {
            const port = this.getPluginInstancePortOrUndefined();
            if (!port?.sanitizeForBaseRedirect)
                break;
            try {
                await port.sanitizeForBaseRedirect(pluginId, plan.previousEffective, plan.nextConfig, plugin.manifest, {
                    retryOnFailure: false,
                });
            }
            catch (error) {
                throw new PluginInstanceSanitizationError(pluginId, error);
            }
            for (const key of plan.redirected)
                sanitizedKeys.add(key);
            plugin = this.plugins.get(pluginId);
            if (!plugin) {
                throw new Error(`Plugin ${pluginId} not found`);
            }
            (0, plugin_uninstaller_1.assertNotUninstalling)(pluginId, plugin);
            plan = this.planConfigUpdate(plugin, pluginId, config);
        }
        this.commitPlannedConfigUpdate(plugin, pluginId, plan, opts);
    }
    sanitizeInstancesAfterBaseRedirect(pluginId, previousBase, nextBase, manifest) {
        const port = this.getPluginInstancePortOrUndefined();
        if (!port?.sanitizeForBaseRedirect)
            return;
        void port.sanitizeForBaseRedirect(pluginId, previousBase, nextBase, manifest).catch((error) => {
            this.logger.warn(`Failed to sanitize plugin instances for ${pluginId} after base host redirect: ${error instanceof Error ? error.message : String(error)}`, { pluginId, action: 'plugin_instance_redirect_sanitize_failed' });
        });
    }
    setPluginSessions(pluginId, sessions, opts) {
        const plugin = this.plugins.get(pluginId);
        if (!plugin) {
            throw new Error(`Plugin ${pluginId} not found`);
        }
        (0, plugin_uninstaller_1.assertNotUninstalling)(pluginId, plugin);
        if (plugin.manifest.sessionScoped === false) {
            throw new Error(`Plugin ${pluginId} is global (not session-scoped) and cannot be activated per session`);
        }
        this.pluginStorage.setPluginSessions(pluginId, sessions, opts);
        plugin.activeSessions = sessions;
        this.logger.log(`Plugin active sessions updated: ${pluginId}`, {
            pluginId,
            action: 'plugin_sessions_updated',
            sessions,
        });
        return plugin;
    }
    setPluginSessionConfig(pluginId, sessionId, config, opts) {
        const plugin = this.plugins.get(pluginId);
        if (!plugin) {
            throw new Error(`Plugin ${pluginId} not found`);
        }
        (0, plugin_uninstaller_1.assertNotUninstalling)(pluginId, plugin);
        if (plugin.manifest.sessionScoped === false) {
            throw new Error(`Plugin ${pluginId} is global (not session-scoped) and has no per-session config`);
        }
        const next = { ...(plugin.sessionConfig ?? {}) };
        if (config && Object.keys(config).length > 0) {
            next[sessionId] = config;
        }
        else {
            delete next[sessionId];
        }
        this.pluginStorage.setPluginSessionConfig(pluginId, next, opts);
        plugin.sessionConfig = next;
        this.logger.debug(`Plugin session config updated: ${pluginId}`, {
            pluginId,
            action: 'plugin_session_config_updated',
            sessionId,
        });
        return plugin;
    }
    async enableInProcess(pluginId, plugin) {
        const context = this.capabilities.createPluginContext(plugin);
        if (!plugin.instance) {
            const mainPath = (0, plugin_paths_1.resolvePluginMainPath)(this.pluginsDir, pluginId, plugin.manifest.main);
            const pluginModule = require(mainPath);
            if (pluginModule.default) {
                plugin.instance = new pluginModule.default();
            }
            else {
                throw new Error(`Plugin ${pluginId} does not export a default class`);
            }
        }
        if (plugin.instance.onLoad) {
            await plugin.instance.onLoad(context);
        }
        if (plugin.instance.onEnable) {
            await plugin.instance.onEnable(context);
        }
    }
    registerBuiltInPlugin(manifest, instance, config = {}) {
        const stored = this.pluginStorage.getPluginConfig(manifest.id) ?? {};
        const effectiveConfig = (0, plugin_activation_1.deepMerge)((0, plugin_activation_1.restorableConfig)(config, stored, manifest) ?? {}, stored);
        const baseCopy = { ...config };
        this.builtInBase.set(manifest.id, baseCopy);
        const pluginInstance = {
            manifest,
            status: plugin_interfaces_1.PluginStatus.INSTALLED,
            config: effectiveConfig,
            instance,
            loadedAt: new Date(),
            builtIn: true,
            activeSessions: this.pluginStorage.getPluginSessions(manifest.id) ?? undefined,
            sessionConfig: this.pluginStorage.getPluginSessionConfig(manifest.id) ?? undefined,
        };
        builtInBaseByPlugin.set(pluginInstance, baseCopy);
        this.plugins.set(manifest.id, pluginInstance);
        this.ensureRegistryEntry(manifest, true);
        this.logger.debug(`Built-in plugin registered: ${manifest.name}`, {
            pluginId: manifest.id,
            action: 'builtin_plugin_registered',
        });
    }
}
exports.PluginLifecycle = PluginLifecycle;
//# sourceMappingURL=plugin-lifecycle.js.map