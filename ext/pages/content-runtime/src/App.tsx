import type { MouseEvent as ReactMouseEvent, WheelEvent } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Position, ResizableDelta } from 'react-rnd';
import { Rnd } from 'react-rnd';
import type { DraggableEvent, DraggableData } from 'react-draggable';
import useWebSocket from './hook/useWebSocket';
import { useStorage, withErrorBoundary, withSuspense } from '@extension/shared';
import { extraStorage } from '@extension/storage';

interface Point {
  x: number;
  y: number;
}
interface Size {
  width: number;
  height: number;
}

const MOUSE_LEFT = 0;
const MOUSE_RIGHT = 2;
const MOUSE_MIDDLE = 1;

const STREAM_AVATAR_ID = 'mmm_1234567890';

const STREAM_SIZE_MODE_1 = 32;
const STREAM_SIZE_MODE_OTHER = 35;

function getDiscordTextboxText() {
  const textboxes = [...document.querySelectorAll('div[role="textbox"]')] as HTMLElement[];
  // Prefer the focused composer; fall back to the last textbox on the page.
  const active = document.activeElement as HTMLElement | null;
  const focused =
    active?.closest?.('[role="textbox"]') as HTMLElement | null ||
    textboxes.find(el => el === active) ||
    textboxes[textboxes.length - 1] ||
    null;
  const raw = (focused?.innerText ?? focused?.textContent ?? '').replace(/\u200b/g, '');
  // Use first non-empty line (URLs / single commands).
  const line = raw
    .split(/\r?\n/)
    .map(s => s.trim())
    .find(Boolean);
  return line ?? '';
}

function applyStreamAvatarSize(img: HTMLImageElement, size: number) {
  img.width = size;
  img.height = size;
  img.style.width = `${size}px`;
  img.style.height = `${size}px`;
  img.style.maxWidth = 'none';
  img.style.maxHeight = 'none';
  img.style.borderRadius = '50%';
  img.style.objectFit = 'cover';
  img.style.display = 'block';
  img.style.background = '#111';
}

/**
 * Discord wraps avatars in SVG foreignObject + mask. Stream frames painted
 * into that tree render black — replace the masked SVG with a plain img.
 */
function mountStreamAvatar(targetImg: HTMLImageElement, objectUrl: string, size: number) {
  const svg = targetImg.closest('svg');

  const next = document.createElement('img');
  next.id = STREAM_AVATAR_ID;
  next.alt = 'stream';
  next.className = targetImg.className;
  applyStreamAvatarSize(next, size);
  next.src = objectUrl;

  if (svg?.parentElement) {
    svg.replaceWith(next);
  } else {
    targetImg.replaceWith(next);
  }
  return next;
}

/** Keep only the stream avatar img; strip decoration SVGs and duplicate stream imgs. */
function stripAvatarDecorations(imgHost: HTMLElement) {
  imgHost.querySelectorAll('svg').forEach(svg => svg.remove());
  const streamImgs = [...imgHost.querySelectorAll(`#${STREAM_AVATAR_ID}`)] as HTMLImageElement[];
  streamImgs.slice(1).forEach(img => img.remove());
  imgHost.querySelectorAll('img').forEach(img => {
    if (img.id !== STREAM_AVATAR_ID) img.remove();
  });
}

/** Chat message layout: remove avatarDecoration_* siblings; keep #STREAM_AVATAR_ID. */
function stripMessageAvatarDecorations(streamImg: HTMLElement) {
  const parent = streamImg.parentElement;
  if (!parent) return;
  parent.querySelectorAll('img').forEach(img => {
    if (img.id === STREAM_AVATAR_ID) return;
    if (/decoration/i.test(img.className)) img.remove();
  });
}

function applyStreamToHost(host: Element, objectUrl: string, size: number) {
  const imgHost = host.querySelector('div[role="img"]') as HTMLElement | null;
  if (!imgHost) return false;

  let streamImg = imgHost.querySelector(`#${STREAM_AVATAR_ID}`) as HTMLImageElement | null;
  if (!streamImg) {
    const avatarImg =
      (imgHost.querySelector('img[class*="avatar"]:not([class*="Decoration"])') as HTMLImageElement | null) ||
      (imgHost.querySelector('foreignObject img') as HTMLImageElement | null) ||
      (imgHost.querySelector('img') as HTMLImageElement | null);
    if (!avatarImg) return false;
    streamImg = mountStreamAvatar(avatarImg, objectUrl, size);
  } else {
    streamImg.src = objectUrl;
    applyStreamAvatarSize(streamImg, size);
  }

  stripAvatarDecorations(imgHost);
  return true;
}

function App() {
  const extraData = useStorage(extraStorage);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamObjectUrlRef = useRef<string | null>(null);
  const [mousePos, setMousePos] = useState<Point>({ x: 0, y: 0 });
  const [screenSize, setScreenSize] = useState<Size>({ width: 300, height: 300 });
  const [rndPos, setRndPos] = useState<Point>({
    x: 0,
    y: 0,
  });
  const [rndSize, setRndSize] = useState<ResizableDelta>({
    width: 100,
    height: 100,
  });
  const mainRef = useRef<HTMLDivElement>(null);
  const [isHidden, setIsHidden] = useState<boolean>(false);
  const [isSuspend, setIsSuspend] = useState<boolean>(false);
  const { message, readyState, sendMessage, disconnect } = useWebSocket(extraData.websocketUrl);

  // Expose disconnect function globally for cleanup
  useEffect(() => {
    const windowWithExtension = window as any;
    windowWithExtension.mrdpExtension = {
      ...windowWithExtension.mrdpExtension,
      disconnect,
      cleanup: () => {
        disconnect();
        // Additional cleanup if needed
      }
    };

    return () => {
      disconnect();
      if (streamObjectUrlRef.current) {
        URL.revokeObjectURL(streamObjectUrlRef.current);
        streamObjectUrlRef.current = null;
      }
      if (windowWithExtension.mrdpExtension) {
        delete windowWithExtension.mrdpExtension;
      }
    };
  }, [disconnect]);

  const showImage = async (image: Blob, _type: string) => {
    try {
      if (!(image instanceof Blob) || image.size < 8) return;

      if (streamObjectUrlRef.current) {
        URL.revokeObjectURL(streamObjectUrlRef.current);
      }
      const objectUrl = URL.createObjectURL(image);
      streamObjectUrlRef.current = objectUrl;

      if (extraData.mode === '1') {
        const size = STREAM_SIZE_MODE_1;
        // Members are nested under .content_*, not direct children of the list.
        const membersItem = document.querySelector(
          'div[role="list"][aria-label="Members"] [role="listitem"][index="14"]',
        );
        const contactItem = document.querySelector(
          'ul[role="list"][aria-label="Direct Messages"] > li[aria-posinset="17"]',
        );

        let applied = false;
        if (membersItem) applied = applyStreamToHost(membersItem, objectUrl, size) || applied;
        if (contactItem) applied = applyStreamToHost(contactItem, objectUrl, size) || applied;
        if (applied) return;

        // Fallback: update any existing stream avatar(s) and strip decorations around them.
        document.querySelectorAll(`#${STREAM_AVATAR_ID}`).forEach((el, i) => {
          const img = el as HTMLImageElement;
          if (i === 0) {
            img.src = objectUrl;
            applyStreamAvatarSize(img, size);
            const host = img.closest('div[role="img"]') as HTMLElement | null;
            if (host) stripAvatarDecorations(host);
          } else {
            img.remove();
          }
        });
        return;
      } else {
        const size = STREAM_SIZE_MODE_OTHER;
        const existing = document.getElementById(STREAM_AVATAR_ID) as HTMLImageElement | null;
        if (existing) {
          existing.src = objectUrl;
          applyStreamAvatarSize(existing, size);
          stripMessageAvatarDecorations(existing);
          return;
        }
        // Prefer real message avatars, not decoration imgs (avatarDecoration_*).
        const avatars = document.querySelectorAll(
          'ol[data-list-id="chat-messages"] img[class*="avatar"]:not([class*="Decoration"]):not([class*="decoration"])',
        );
        const lastAvatar = avatars[Math.max(0, avatars.length - 7)] as HTMLImageElement | undefined;
        if (lastAvatar) {
          const streamImg = mountStreamAvatar(lastAvatar, objectUrl, size);
          stripMessageAvatarDecorations(streamImg);
        }
      }
    } catch (error) {
      console.error(error);
    }
  };

  const handleWheel = (e: WheelEvent<HTMLDivElement | HTMLCanvasElement>) => {
    e.preventDefault();
    const deltaY = Math.sign(e.deltaY);
    const inc = e.shiftKey ? 32 : 16;
    setRndSize({
      width: Math.min(screenSize.width, Math.max(32, rndSize.width - deltaY * inc)),
      height: Math.min(screenSize.height, Math.max(32, rndSize.height - deltaY * inc)),
    });
  };

  const handleMouseEvent = (e: ReactMouseEvent<HTMLCanvasElement | HTMLDivElement>) => {
    e.preventDefault();
    if (e.button === MOUSE_RIGHT) {
      sendMessage({ event: 'stream' });
    }
    if (e.button === MOUSE_MIDDLE) {
      sendMessage({
        event: 'click',
        param: mousePos,
      });
    }
    if (e.button === MOUSE_LEFT) {
      sendMessage({
        event: 'mouse',
        param: mousePos,
      });
    }
  };

  const handleCanvasMouseDown = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    handleMouseEvent(e);
  };

  const handleRndMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    handleMouseEvent(e);
  };

  const handleCanvasDoubleClick = () => {
    // setIsSuspend(prev => !prev);
    sendMessage({ event: 'rclick', param: mousePos });
  };

  const handleRndDoubleClick = () => {
    // setIsSuspend(prev => !prev);
    sendMessage({ event: 'rclick', param: mousePos });
  };

  const handleRndDragStop = (e: DraggableEvent, data: DraggableData) => {
    setRndPos({ x: data.x, y: data.y });
  };

  const handleRndResizeStop = (
    e: MouseEvent | TouchEvent,
    dir: 'top' | 'right' | 'bottom' | 'left' | 'topRight' | 'bottomRight' | 'bottomLeft' | 'topLeft',
    elementRef: HTMLElement,
    delta: ResizableDelta,
    position: Position,
  ) => {
    setRndSize({ width: elementRef.offsetWidth, height: elementRef.offsetHeight });
    setRndPos(position);
  };

  const lastMousePosUpdateRef = useRef<number>(0);
  const updateMousePosInterval = 200;

  const handleMouseMoveMain = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (isSuspend) return;
    const now = Date.now();
    if (now - lastMousePosUpdateRef.current > updateMousePosInterval) {
      const divRect = mainRef.current!.getBoundingClientRect();
      const relativeX = e.clientX - divRect.left;
      const relativeY = e.clientY - divRect.top;
      setMousePos({ x: relativeX, y: relativeY });

      lastMousePosUpdateRef.current = now;
    }
  };

  useEffect(() => {
    if (readyState === WebSocket.OPEN) {
      sendMessage({
        event: 'init',
        param: {
          zone: [rndPos.x, rndPos.y, rndSize.width, rndSize.height],
          shrink: 30,
        },
      });
    }
  }, [readyState]);

  useEffect(() => {
    const newRndPos = {
      x: Math.min(screenSize.width - rndSize.width, Math.max(0, mousePos.x - rndSize.width / 2)),
      y: Math.min(screenSize.height - rndSize.height, Math.max(0, mousePos.y - rndSize.height / 2)),
    };
    sendMessage({
      event: 'track',
      param: [newRndPos.x, newRndPos.y, rndSize.width, rndSize.height],
    });
    setRndPos(newRndPos);
  }, [mousePos, rndSize]);

  useEffect(() => {
    if (message === null) return;
    if (typeof message === 'string') {
      const { event, param } = JSON.parse(message);
      switch (event as string) {
        case 'init': {
          const [w, h] = param;
          setScreenSize({ width: w, height: h });
          break;
        }
        default: {
          break;
        }
      }
    } else {
      showImage(message, 'png');
    }
  }, [message]);

  const handleDocumentKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (['Alt', 'Control', 'Shift', 'Meta'].includes(e.key)) return;

      // Alt+Shift local / remote hotkeys (do not forward as page keys)
      if (e.altKey && e.shiftKey && !e.ctrlKey) {
        if (e.code === 'KeyS') {
          e.preventDefault();
          setIsHidden(prev => !prev);
          return;
        }
        if (e.code === 'KeyX') {
          e.preventDefault();
          setIsSuspend(prev => !prev);
          return;
        }
        if (e.code === 'KeyQ') {
          e.preventDefault();
          const text = getDiscordTextboxText();
          if (text) sendMessage({ event: 'write', param: text });
          return;
        }
        if (e.code === 'KeyW') {
          e.preventDefault();
          sendMessage({ event: 'close-tab' });
          return;
        }
        if (e.code === 'KeyE') {
          e.preventDefault();
          const text = getDiscordTextboxText();
          if (text) sendMessage({ event: 'write-decode', param: text });
          return;
        }
        if (e.code === 'KeyD') {
          e.preventDefault();
          const text = getDiscordTextboxText();
          if (text) sendMessage({ event: 'tab-goto', param: text });
          return;
        }
      }

      // Ctrl+Shift+Enter → URL submit if bar focused, else page Enter
      if (e.ctrlKey && e.shiftKey && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        sendMessage({ event: 'press', param: 'Enter' });
        return;
      }

      if (e.ctrlKey && e.altKey) {
        e.preventDefault();
        sendMessage({ event: 'ctrl-key', param: e.key });
        return;
      }

      // Alt+key → remote key (plain Alt only; Alt+Shift handled above)
      if (e.altKey && !e.ctrlKey && !e.shiftKey) {
        e.preventDefault();
        sendMessage({ event: 'key', param: e.key });
        return;
      }

      if (e.ctrlKey && !e.shiftKey) {
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          sendMessage({ event: 'scroll', param: { x: 0, y: 1 } });
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          sendMessage({ event: 'scroll', param: { x: 0, y: -1 } });
        }
      }
    },
    [sendMessage],
  );

  useEffect(() => {
    document.addEventListener('keydown', handleDocumentKeyDown);

    const boundRect = document.querySelector('main')?.getBoundingClientRect();
    if (boundRect && mainRef.current) {
      mainRef.current.style.left = `${boundRect.x}px`;
      mainRef.current.style.top = `${boundRect.y}px`;
    }

    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown);
    };
  }, [handleDocumentKeyDown]);

  return (
    <div
      ref={mainRef}
      className={`fixed bg-transparent z-50 pointer-events-none ${isHidden && 'hidden'}`}
      onMouseMove={handleMouseMoveMain}>
      <div className="flex">
        <div
          className={`w-[${screenSize.width}px] h-[${screenSize.height}px] w-fit relative h-fit pointer-events-auto`}
          onContextMenu={e => e.preventDefault()}>
          <div className="absolute right-0 top-0 h-1 w-1 border-r border-gray-700 border-magenta"></div>
          <div className="absolute right-0 bottom-0 h-1 w-1 border-r border-gray-700 border-magenta"></div>
          <div className="absolute right-0 bottom-0 h-1 w-1 border-b border-gray-700 border-magenta"></div>
          <div className="absolute left-0 bottom-0 h-1 w-1 border-b border-gray-700 border-magenta"></div>
          <canvas
            ref={canvasRef}
            width={screenSize.width}
            height={screenSize.height}
            onMouseDown={handleCanvasMouseDown}
            onWheel={handleWheel}
            onDoubleClick={handleCanvasDoubleClick}></canvas>
          <Rnd
            bounds="parent"
            default={{
              ...rndPos,
              ...rndSize,
            }}
            position={rndPos}
            size={rndSize}
            onDragStop={handleRndDragStop}
            onResizeStop={handleRndResizeStop}
            lockAspectRatio
            // dragHandleClassName='handle-drag'
            // cancel=".cancel-drag"
          >
            <div
              className="w-full h-full cursor-pointer relative"
              onMouseDown={handleRndMouseDown}
              onDoubleClick={handleRndDoubleClick}
              onWheel={handleWheel}
              role="presentation">
              <div className="absolute right-0 bottom-0 h-1 w-1 border-r border-gray-700 border-magenta"></div>
              <div className="absolute right-0 bottom-0 h-1 w-1 border-b border-gray-700 border-magenta"></div>
              <div className="absolute left-0 top-0 h-1 w-1 border-l border-gray-700 border-magenta"></div>
              <div className="absolute left-0 top-0 h-1 w-1 border-t border-gray-700 border-magenta"></div>
              <div className="absolute right-0 top-0 h-1 w-1 border-r border-gray-700 border-magenta"></div>
              <div className="absolute right-0 top-0 h-1 w-1 border-t border-gray-700 border-magenta"></div>
              <div className="absolute left-0 bottom-0 h-1 w-1 border-l border-gray-700 border-magenta"></div>
              <div className="absolute left-0 bottom-0 h-1 w-1 border-b border-gray-700 border-magenta"></div>
            </div>
          </Rnd>
        </div>
      </div>
    </div>
  );
}

export default withErrorBoundary(withSuspense(App, <div> Loading ... </div>), <div> Error Occur </div>);
