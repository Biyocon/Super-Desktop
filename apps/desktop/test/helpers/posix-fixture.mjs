export const requiresPosix = {
  skip: process.platform === "win32" ? "Requires a native POSIX environment" : false,
};
