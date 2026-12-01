import type { Manifest, ManifestParserInterface } from './types.js';

export const ManifestParserImpl: ManifestParserInterface = {
  convertManifestToString: (manifest, isFirefox) => {
    if (isFirefox) {
      manifest = convertToFirefoxCompatibleManifest(manifest);
    } else {
      const chromeManifest = { ...manifest } as { [key: string]: unknown };
      delete chromeManifest.browser_specific_settings;
      manifest = chromeManifest as Manifest;
    }

    return JSON.stringify(manifest, null, 2);
  },
};

const convertToFirefoxCompatibleManifest = (manifest: Manifest) => {
  const manifestCopy = {
    ...manifest,
  } as { [key: string]: unknown };

  const existingBss = (manifestCopy.browser_specific_settings ?? {}) as {
    gecko?: Record<string, unknown>;
  };
  manifestCopy.browser_specific_settings = {
    ...existingBss,
    gecko: {
      ...(existingBss.gecko ?? {}),
      data_collection_permissions: {
        required: ['none'],
      },
    },
  };

  if (manifest.background?.service_worker) {
    manifestCopy.background = {
      scripts: [manifest.background.service_worker],
      type: 'module',
    };
  }
  if (manifest.options_page) {
    manifestCopy.options_ui = {
      page: manifest.options_page,
      browser_style: false,
    };
  }
  manifestCopy.content_security_policy = {
    extension_pages: "script-src 'self'; object-src 'self'",
  };
  manifestCopy.permissions = (manifestCopy.permissions as string[]).filter(value => value !== 'sidePanel');

  delete manifestCopy.options_page;
  delete manifestCopy.side_panel;
  return manifestCopy as Manifest;
};
