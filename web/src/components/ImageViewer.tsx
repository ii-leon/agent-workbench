import { useEffect, useState } from 'react';
import { RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';

interface ImageViewerProps {
  src: string;
  name: string;
  onClose: () => void;
}

export default function ImageViewer({ src, name, onClose }: ImageViewerProps) {
  const [scale, setScale] = useState(1);

  useEffect(() => setScale(1), [src]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="image-viewer" role="dialog" aria-modal="true" aria-label="Image viewer" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="image-viewer-card" onMouseDown={(event) => event.stopPropagation()}>
        <div className="image-viewer-head">
          <span className="image-viewer-name" title={name}>{name}</span>
          <div className="image-viewer-tools">
            <button type="button" className="icon-btn" onClick={() => setScale((value) => Math.max(0.25, Number((value - 0.25).toFixed(2))))} title="Zoom out" aria-label="Zoom out"><ZoomOut size={16} /></button>
            <span className="image-viewer-scale">{Math.round(scale * 100)}%</span>
            <button type="button" className="icon-btn" onClick={() => setScale((value) => Math.min(4, Number((value + 0.25).toFixed(2))))} title="Zoom in" aria-label="Zoom in"><ZoomIn size={16} /></button>
            <button type="button" className="icon-btn" onClick={() => setScale(1)} title="Reset zoom" aria-label="Reset zoom"><RotateCcw size={15} /></button>
            <button type="button" className="icon-btn" onClick={onClose} title="Close image" aria-label="Close image"><X size={18} /></button>
          </div>
        </div>
        <div className="image-viewer-body">
          <img src={src} alt={name} style={{ transform: `scale(${scale})` }} />
        </div>
      </div>
    </div>
  );
}
