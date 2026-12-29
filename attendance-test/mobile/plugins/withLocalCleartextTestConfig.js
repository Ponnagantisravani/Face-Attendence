const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');

function resolveCleartextHosts() {
  const hosts = new Set();
  const explicitHost = (process.env.EXPO_PUBLIC_CLEARTEXT_TEST_HOST || '').trim();
  if (explicitHost) {
    hosts.add(explicitHost);
  }

  const apiUrl = (process.env.EXPO_PUBLIC_API_URL || '').trim();
  if (apiUrl.startsWith('http://')) {
    try {
      const parsed = new URL(apiUrl);
      if (parsed.hostname) {
        hosts.add(parsed.hostname);
      }
    } catch {
      // ignore invalid URL
    }
  }

  if (hosts.size > 0) {
    hosts.add('127.0.0.1');
    hosts.add('localhost');
  }

  return Array.from(hosts);
}

/**
 * Allows plain HTTP ONLY to the configured local laptop Wi-Fi IP (and localhost)
 * for LAN testing. Global cleartext traffic stays disabled (`cleartextTrafficPermitted="false"`).
 * When no http:// test host is configured (e.g., Render HTTPS), no allowlist is added.
 */
function withLocalCleartextTestConfig(config) {
  const hosts = resolveCleartextHosts();
  if (hosts.length === 0) {
    return config;
  }

  config = withDangerousMod(config, [
    'android',
    async modConfig => {
      const xmlDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'res',
        'xml'
      );
      fs.mkdirSync(xmlDir, { recursive: true });

      const domainEntries = hosts
        .map(host => `        <domain includeSubdomains="false">${host}</domain>`)
        .join('\n');

      const xmlContent = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config cleartextTrafficPermitted="true">
${domainEntries}
    </domain-config>
</network-security-config>
`;
      fs.writeFileSync(path.join(xmlDir, 'network_security_config.xml'), xmlContent, 'utf8');
      return modConfig;
    },
  ]);

  config = withAndroidManifest(config, modConfig => {
    const app = modConfig.modResults.manifest.application?.[0];
    if (app && app.$) {
      app.$['android:networkSecurityConfig'] = '@xml/network_security_config';
      // Ensure global cleartext flag is NOT set to true
      if (app.$['android:usesCleartextTraffic'] === 'true') {
        delete app.$['android:usesCleartextTraffic'];
      }
    }
    return modConfig;
  });

  return config;
}

module.exports = withLocalCleartextTestConfig;
