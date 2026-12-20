// in the browser our "files" are just urls, so hand them back as they are

export function fileURLToPath (url: string | URL) {
  return typeof url === 'string' ? url : url.href;
}

export default {
  fileURLToPath
};
