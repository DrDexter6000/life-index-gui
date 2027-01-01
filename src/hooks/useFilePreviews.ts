import { useEffect, useState } from 'react';

export function filePreviewKey(file: File): string {
  return `${file.name}-${file.size}-${file.lastModified}`;
}

/** Local thumbnails for picked images, by {@link filePreviewKey}. */
export function useFilePreviews(files: File[]): Record<string, string> {
  const [previews, setPreviews] = useState<Record<string, string>>({});

  useEffect(() => {
    const urls: Record<string, string> = {};
    const created: string[] = [];
    for (const file of files) {
      if (file.type.startsWith('image/') && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(file);
        urls[filePreviewKey(file)] = url;
        created.push(url);
      }
    }
    setPreviews(urls);
    return () => {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (const url of created) URL.revokeObjectURL(url);
      }
    };
  }, [files]);

  return previews;
}
