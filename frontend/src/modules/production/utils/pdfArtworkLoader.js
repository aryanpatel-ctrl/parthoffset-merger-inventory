import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

/**
 * Loads a PDF from a URL and returns an array of base64 data URLs for each page.
 * 
 * @param {string} pdfUrl - The URL to fetch the raw PDF bytes
 * @param {number} scale - Render quality scale (default 6 for ultra high-resolution print quality)
 * @returns {Promise<string[]>} Array of base64 encoded images
 */
export async function loadPdfPagesAsImages(pdfUrl, scale = 8) {
  try {
    const response = await fetch(pdfUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch file: ${response.status} ${response.statusText}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const uint8Array = new Uint8Array(arrayBuffer);

    // Check if the file starts with the PDF magic number "%PDF" ([0x25, 0x50, 0x44, 0x46])
    const isPdf = uint8Array.length >= 4 &&
                  uint8Array[0] === 0x25 &&
                  uint8Array[1] === 0x50 &&
                  uint8Array[2] === 0x44 &&
                  uint8Array[3] === 0x46;

    if (isPdf) {
      const ver = pdfjsLib.version || '3.11.174';
      const cMapUrl = `https://unpkg.com/pdfjs-dist@${ver}/cmaps/`;
      const standardFontDataUrl = `https://unpkg.com/pdfjs-dist@${ver}/standard_fonts/`;

      const pdf = await pdfjsLib.getDocument({
        data: uint8Array,
        cMapUrl,
        cMapPacked: true,
        standardFontDataUrl,
        enableXfa: true
      }).promise;

      const pageImages = [];

      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        const page = await pdf.getPage(pageNum);
        
        // Dynamically calculate target scale so maximum canvas dimension stays within safe browser limits (max 4096px)
        const unscaledViewport = page.getViewport({ scale: 1.0 });
        const maxUnscaledDim = Math.max(unscaledViewport.width, unscaledViewport.height) || 1;
        const dynamicScale = Math.min(scale, Math.max(2.0, 4096 / maxUnscaledDim));
        const viewport = page.getViewport({ scale: dynamicScale });

        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');

        // High quality rendering settings
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        // Fill with white background because JPEG doesn't support transparency
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({
          canvasContext: ctx,
          viewport,
          intent: 'print',
          renderInteractiveForms: true
        }).promise;

        pageImages.push(canvas.toDataURL('image/jpeg', 1.0));
      }

      return pageImages;
    } else {
      // Treat the URL payload as an image (JPG, PNG, WEBP, GIF, etc.)
      const blob = new Blob([arrayBuffer]);
      const imageUrl = URL.createObjectURL(blob);

      try {
        const img = new Image();
        img.crossOrigin = 'anonymous';

        const loadedImg = await new Promise((resolve, reject) => {
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('Failed to load image file. Make sure it is a valid image or PDF.'));
          img.src = imageUrl;
        });

        const canvas = document.createElement('canvas');
        canvas.width = loadedImg.naturalWidth || loadedImg.width;
        canvas.height = loadedImg.naturalHeight || loadedImg.height;
        const ctx = canvas.getContext('2d');

        // High quality rendering settings
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        // Fill with white background in case of PNG/GIF transparency
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.drawImage(loadedImg, 0, 0);

        const dataUrl = canvas.toDataURL('image/jpeg', 1.0);
        return [dataUrl];
      } finally {
        URL.revokeObjectURL(imageUrl);
      }
    }
  } catch (error) {
    console.error("Failed to load artwork:", error);
    throw error;
  }
}





