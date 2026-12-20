import path from 'path-browserify';

// every playground file lives on a posix-ish pretend disk

export const { basename, dirname, extname, join, resolve } = path;

export default path;
