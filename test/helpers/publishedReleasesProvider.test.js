const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HttpError } = require("builder-util-runtime");
const { GitHubProvider } = require("electron-updater/out/providers/GitHubProvider");
const {
  PublishedReleasesProvider,
  newestPublishedTag,
} = require("../../src/helpers/publishedReleasesProvider");

const feedFile = (version) =>
  `version: ${version}\nfiles:\n  - url: Loqui-${version}-mac-arm64.zip\n    sha512: c2hh\n    size: 1\npath: Loqui-${version}-mac-arm64.zip\nsha512: c2hh\nreleaseDate: '2026-10-28T15:07:15.679Z'\n`;

// GitHub as it stood when this was written: v0.1.0-beta.3 is tagged but its
// release is a draft, so its files are not public. The atom feed lists the
// tag anyway; the REST API, without a token, lists only published releases.
const github = {
  "github.com/snowopsdev/loqui/releases.atom": `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry><link rel="alternate" type="text/html" href="https://github.com/snowopsdev/loqui/releases/tag/v0.1.0-beta.3"/><title>v0.1.0-beta.3</title><content>No content.</content></entry>
  <entry><link rel="alternate" type="text/html" href="https://github.com/snowopsdev/loqui/releases/tag/v0.1.0-beta.2"/><title>Loqui v0.1.0-beta.2</title><content>No content.</content></entry>
</feed>`,
  "api.github.com/repos/snowopsdev/loqui/releases?per_page=30": JSON.stringify([
    { tag_name: "v0.1.0-beta.2", draft: false, prerelease: true },
    { tag_name: "v0.1.0-beta.1", draft: false, prerelease: true },
  ]),
  "github.com/snowopsdev/loqui/releases/download/v0.1.0-beta.2/beta-mac.yml":
    feedFile("0.1.0-beta.2"),
  "github.com/snowopsdev/loqui/releases/download/v0.1.0-beta.2/beta-linux.yml":
    feedFile("0.1.0-beta.2"),
  // An arm64 Linux host asks for its own file.
  "github.com/snowopsdev/loqui/releases/download/v0.1.0-beta.2/beta-linux-arm64.yml":
    feedFile("0.1.0-beta.2"),
};
const executor = (served) => ({
  request: async (options) => {
    const key = `${options.hostname}${options.path}`;
    if (!(key in served)) throw new HttpError(404);
    return served[key];
  },
});
const provider = (Provider, platform = "darwin", served = github) =>
  new Provider(
    { provider: "custom", owner: "snowopsdev", repo: "loqui" },
    { channel: "beta", allowPrerelease: true, currentVersion: { raw: "0.1.0-beta.1" } },
    { executor: executor(served), platform, isUseMultipleRangeRequest: false }
  );

test("[change-driving] a tag whose release is a draft no longer fails every beta check", async () => {
  // What every installed beta does today.
  await assert.rejects(provider(GitHubProvider).getLatestVersion(), (error) => {
    assert.equal(error.code, "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND");
    assert.match(error.message, /releases\/download\/v0\.1\.0-beta\.3\//);
    return true;
  });
  for (const platform of ["darwin", "linux"]) {
    const published = provider(PublishedReleasesProvider, platform);
    const info = await published.getLatestVersion();
    assert.equal(info.tag, "v0.1.0-beta.2");
    assert.equal(info.version, "0.1.0-beta.2");
    const [file] = published.resolveFiles(info);
    assert.equal(
      file.url.href,
      "https://github.com/snowopsdev/loqui/releases/download/v0.1.0-beta.2/Loqui-0.1.0-beta.2-mac-arm64.zip"
    );
  }
});

test("a stable release on the beta channel falls back to the latest channel file", async () => {
  const served = {
    "api.github.com/repos/snowopsdev/loqui/releases?per_page=30": JSON.stringify([
      { tag_name: "v0.1.0", draft: false, prerelease: false },
      { tag_name: "v0.1.0-beta.2", draft: false, prerelease: true },
    ]),
    "github.com/snowopsdev/loqui/releases/download/v0.1.0/latest-mac.yml": feedFile("0.1.0"),
  };
  const info = await provider(PublishedReleasesProvider, "darwin", served).getLatestVersion();
  assert.equal(info.tag, "v0.1.0");
  assert.equal(info.version, "0.1.0");
});

test("no published release, or no list, is an error the update manager reports", async () => {
  const none = { "api.github.com/repos/snowopsdev/loqui/releases?per_page=30": "[]" };
  await assert.rejects(provider(PublishedReleasesProvider, "darwin", none).getLatestVersion(), {
    code: "ERR_UPDATER_NO_PUBLISHED_VERSIONS",
  });
  await assert.rejects(provider(PublishedReleasesProvider, "darwin", {}).getLatestVersion(), {
    code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND",
  });
});

test("only published releases on the client's channel are chosen, newest by version", () => {
  const releases = [
    { tag_name: "v0.2.0-beta.1", draft: true, prerelease: true },
    { tag_name: "v0.1.0-alpha.9", draft: false, prerelease: true },
    { tag_name: "v0.1.0-beta.10", draft: false, prerelease: true },
    { tag_name: "v0.1.0-beta.9", draft: false, prerelease: true },
    { tag_name: "v0.0.9", draft: false, prerelease: false },
    { tag_name: "v0.0.8-rc", draft: false, prerelease: false },
    { tag_name: "v0.0.10", draft: false, prerelease: true },
    { tag_name: "docs-2026", draft: false, prerelease: false },
    null,
  ];
  assert.equal(newestPublishedTag(releases, true), "v0.1.0-beta.10");
  assert.equal(newestPublishedTag(releases, false), "v0.0.9");
  assert.equal(newestPublishedTag([], true), null);
  assert.equal(newestPublishedTag({ message: "API rate limit exceeded" }, true), null);
});
