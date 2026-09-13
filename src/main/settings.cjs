const path = require("node:path");
const fs = require("node:fs/promises");

function createSettingsStore(userDataDirectory, fsPromises = fs) {
  const settingsPath = path.join(userDataDirectory, "settings.json");

  async function read() {
    try {
      const value = JSON.parse(await fsPromises.readFile(settingsPath, "utf8"));
      return {
        lastDownloadDirectory: typeof value.lastDownloadDirectory === "string"
          ? value.lastDownloadDirectory
          : null
      };
    } catch (error) {
      if (error.code === "ENOENT" || error.name === "SyntaxError") {
        return { lastDownloadDirectory: null };
      }
      throw error;
    }
  }

  async function write(value) {
    await fsPromises.mkdir(userDataDirectory, { recursive: true });
    await fsPromises.writeFile(settingsPath, JSON.stringify(value, null, 2), "utf8");
  }

  return { read, write, settingsPath };
}

module.exports = { createSettingsStore };
