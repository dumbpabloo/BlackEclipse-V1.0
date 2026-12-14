import React from 'react';

type ImageProps = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  src: string | { src: string };
  fill?: boolean;
  priority?: boolean;
  unoptimized?: boolean;
};

export default function Image({ src, fill, priority: _priority, unoptimized: _unoptimized, style, ...rest }: ImageProps) {
  const url = typeof src === 'string' ? src : src.src;
  return <img src={url} style={fill ? { position: 'absolute', inset: 0, width: '100%', height: '100%', ...style } : style} {...rest} />;
}
