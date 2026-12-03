// electron-updater's GitHub provider finds the newest beta in the releases.atom
// feed, which also lists a tag whose release is still a draft. A draft's files
// are not public, so while one exists every update check fails on its missing
// channel file. For a client that takes betas, this provider picks the newest
// release from the REST API instead, which lists only published releases to a
// client without a token, and then reads the channel file the same way the
// GitHub provider does.
const semver = require("semver");
const { CancellationToken, HttpError, newError } = require("builder-util-runtime");
const { GitHubProvider } = require("electron-updater/out/providers/GitHubProvider");
const { parseUpdateInfo } = require("electron-updater/out/providers/Provider");
const { getChannelFilename, newUrlFromBase } = require("electron-updater/out/util");

// The newest published stable or beta release, for a client that takes betas.
function newestPublishedTag(releases) {
  let newest = null;
  for (const release of Array.isArray(releases) ? releases : []) {
    if (!release || release.draft || typeof release.tag_name !== "string") continue;
    const version = semver.valid(release.tag_name);
    if (!version) continue;
    const channel = semver.prerelease(version)?.[0];
    if (channel != null && channel !== "beta") continue;
    if (!newest || semver.gt(version, newest.version)) newest = { tag: release.tag_name, version };
  }
  return newest?.tag ?? null;
}

class PublishedReleasesProvider extends GitHubProvider {
  async getLatestVersion() {
    const token = new CancellationToken();
    // A stable client takes GitHub's latest release, which is never a draft or
    // a prerelease, as the GitHub provider does.
    const tag = this.updater.allowPrerelease
      ? await this.newestPublishedBeta(token)
      : await this.getLatestTagName(token);
    if (tag == null)
      throw newError("No published versions on GitHub", "ERR_UPDATER_NO_PUBLISHED_VERSIONS");

    // From here on, as the GitHub provider: a beta's own channel file, falling
    // back to latest when prereleases are allowed.
    const fetchData = async (channelName) => {
      const file = getChannelFilename(channelName);
      const url = newUrlFromBase(this.getBaseDownloadPath(tag, file), this.baseUrl);
      try {
        return { file, url, data: await this.httpRequest(url, {}, token) };
      } catch (e) {
        if (e instanceof HttpError && e.statusCode === 404)
          throw newError(
            `Cannot find ${file} in the latest release artifacts (${url}): ${e.stack || e.message}`,
            "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND"
          );
        throw e;
      }
    };
    let channel = this.channel;
    const prerelease = semver.prerelease(tag)?.[0];
    if (this.updater.allowPrerelease && prerelease)
      channel = this.getCustomChannelName(String(prerelease));
    let found;
    try {
      found = await fetchData(channel);
    } catch (e) {
      if (!this.updater.allowPrerelease) throw e;
      found = await fetchData(this.getDefaultChannelName());
    }
    return { tag, ...parseUpdateInfo(found.data, found.file, found.url) };
  }

  // Releases are listed newest first, so the newest published beta is on the
  // first page unless 30 newer drafts precede it.
  async newestPublishedBeta(token) {
    const { owner, repo } = this.options;
    const listUrl = newUrlFromBase(`/repos/${owner}/${repo}/releases?per_page=30`, this.baseApiUrl);
    let releases;
    try {
      releases = JSON.parse(
        await this.httpRequest(listUrl, { accept: "application/vnd.github+json" }, token)
      );
    } catch (e) {
      throw newError(
        `Unable to list releases on GitHub (${listUrl}): ${e.stack || e.message}`,
        "ERR_UPDATER_LATEST_VERSION_NOT_FOUND"
      );
    }
    return newestPublishedTag(releases);
  }
}

module.exports = { PublishedReleasesProvider, newestPublishedTag };
