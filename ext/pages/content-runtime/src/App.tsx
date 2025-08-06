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

const HTML_SVG = `<svg width="46.4" height="38.4" viewBox="0 0 46.4 38.4" class="avatarDecoration_c51b4e" aria-hidden="true">
  <foreignObject x="0" y="0" width="38.4" height="38.4"
    mask="url(#svg-mask-avatar-decoration-status-round-32)">
    <div class="avatarStack_c51b4e">
      <img class="avatar_c51b4e"
        src="https://cdn.discordapp.com/avatar-decoration-presets/a_a02f615e00ef516c98adf7e93ebe881f.png?size=40&passthrough=false"
        alt=" " aria-hidden="true">
    </div>
  </foreignObject>
</svg>`;

function createElementFromHTML(htmlString: string) {
  const div = document.createElement('div');
  div.innerHTML = htmlString.trim();
  return div.firstChild;
}

function App() {
  const extraData = useStorage(extraStorage);
  const canvasRef = useRef<HTMLCanvasElement>(null);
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
      if (windowWithExtension.mrdpExtension) {
        delete windowWithExtension.mrdpExtension;
      }
    };
  }, [disconnect]);

  const showImage = async (image: Blob, type: string) => {
    try {
      // Convert Blob to base64
      const arrayBuffer = await image.arrayBuffer();
      const base64 = btoa(String.fromCharCode(...new Uint8Array(arrayBuffer)));
      const dataUrl = `data:image/${type};base64,${base64}`;
      
      if (document.querySelector('#mmm_1234567890')) {
        (document.querySelector('#mmm_1234567890') as HTMLImageElement).src = dataUrl;
        return;
      }
      if(extraData.mode === '1'){
        const membersDiv = document.querySelector('div[role="list"][aria-label="Members"] > div[index="14"]');
        const contactDiv = document.querySelector(
          'ul[role="list"][aria-label="Direct Messages"] > li[aria-posinset="17"]',
        );
        if (membersDiv) {
          if (membersDiv.querySelectorAll('div[role="img"] svg').length < 2) {
            membersDiv.querySelector('div[role="img"]')?.appendChild(createElementFromHTML(HTML_SVG)!);
          }
          membersDiv.querySelectorAll('img')[1]!.src =
            'https://cdn.discordapp.com/avatar-decoration-presets/a_a02f615e00ef516c98adf7e93ebe881f.png?size=40&passthrough=false';
          membersDiv.querySelector('img')!.src = dataUrl;
          membersDiv.querySelector('img')!.setAttribute('id', 'mmm_1234567890');
        }
        if (contactDiv) {
          if (contactDiv.querySelectorAll('div[role="img"] svg').length < 2) {
            contactDiv.querySelector('div[role="img"]')?.appendChild(createElementFromHTML(HTML_SVG)!);
          }
          contactDiv.querySelectorAll('img')[1]!.src =
            'https://cdn.discordapp.com/avatar-decoration-presets/a_a02f615e00ef516c98adf7e93ebe881f.png?size=40&passthrough=false';
          contactDiv.querySelector('img')!.src = dataUrl;
          contactDiv.querySelector('img')!.setAttribute('id', 'mmm_1234567890');
        }
      } else {
        const avatars = document.querySelectorAll('ol[data-list-id="chat-messages"] img[class^="avatar"]');
        const lastAvatar = avatars[avatars.length - 7]; 
        lastAvatar?.setAttribute('id', 'mmm_1234567890');
        lastAvatar?.setAttribute('src', dataUrl);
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
      showImage(message, 'jpeg');
    }
  }, [message]);

  const handleDocumentKeyPress = useCallback(
    (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey) {
        if (e.code === 'KeyQ') {
          const text = document.querySelector('div[role="textbox"]')?.textContent;
          if (text) sendMessage({ event: 'write', param: text });
        }
        if (e.code === 'KeyX') {
          setIsSuspend(prev => !prev);
          // sendMessage({
          //   event: 'rclick',
          //   param: mousePos,
          // });
        }
        if (e.code === 'KeyF') {
          setIsHidden(prev => !prev);
        }
      }
    },
    [mousePos],
  );

  const handleDocumentKeyDown = (e: KeyboardEvent) => {
    if (e.altKey) {
      if (['Alt', 'Control', 'Shift'].includes(e.key)) return;
      sendMessage({ event: 'key', param: e.key });
    }
    if (e.ctrlKey) {
      if (e.key === 'ArrowUp') {
        sendMessage({
          event: 'scroll',
          param: { x: 0, y: 1 },
        });
      }
      if (e.key === 'ArrowDown') {
        sendMessage({
          event: 'scroll',
          param: { x: 0, y: -1 },
        });
      }
    }
    if (e.ctrlKey && e.altKey) {
      if (['Alt', 'Control', 'Shift'].includes(e.key)) return;
      sendMessage({ event: 'ctrl-key', param: e.key });
    }
  };

  useEffect(() => {
    document.addEventListener('keypress', handleDocumentKeyPress);
    document.addEventListener('keydown', handleDocumentKeyDown);
    // document.querySelector('button[aria-label="Open GIF picker"]')?.addEventListener('contextmenu', event => {
    //   sendMessage({
    //     event: 'scroll',
    //     param: { x: 0, y: 1 },
    //   });
    // });
    // document.querySelector('button[aria-label="Open sticker picker"]')?.addEventListener('contextmenu', event => {
    //   sendMessage({
    //     event: 'scroll',
    //     param: { x: 0, y: -1 },
    //   });
    // });

    const boundRect = document.querySelector('main')?.getBoundingClientRect();
    if (boundRect && mainRef.current) {
      mainRef.current.style.left = `${boundRect.x}px`;
      mainRef.current.style.top = `${boundRect.y}px`;
    }

    return () => {
      document.removeEventListener('keypress', handleDocumentKeyPress);
      document.removeEventListener('keydown', handleDocumentKeyDown);
    };
  }, []);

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
