import SparkMD5 from 'spark-md5';

// md5 is all the compiler ever asks for, so that's all we bring

class Hash {
  private spark = new SparkMD5.ArrayBuffer();

  update (data: Uint8Array) {
    const copy = data.slice();
    this.spark.append(copy.buffer);

    return this;
  }

  digest (encoding: 'hex') {
    if (encoding !== 'hex') {
      throw new Error('Only hex digests are supported.');
    }

    return this.spark.end();
  }
}

export function createHash (algorithm: string) {
  if (algorithm !== 'md5') {
    throw new Error(`Unsupported hash: ${algorithm}`);
  }

  return new Hash();
}

export default {
  createHash
};
