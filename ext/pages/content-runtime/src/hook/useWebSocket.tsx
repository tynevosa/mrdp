import { useState, useEffect, useRef, useCallback } from 'react';

const useWebSocket = (url: string) => {
  const [message, setMessage] = useState<string | Blob | null>(null);
  const [readyState, setReadyState] = useState<number>(WebSocket.CONNECTING);
  const socket = useRef<WebSocket | null>(null);

  const disconnect = useCallback(() => {
    if (socket.current) {
      socket.current.close();
      socket.current = null;
      setReadyState(WebSocket.CLOSED);
    }
  }, []);

  useEffect(() => {
    if (!url) return;

    const ws = new WebSocket(url);
    ws.binaryType = 'blob';

    ws.onopen = () => setReadyState(ws.readyState);
    ws.onmessage = event => setMessage(event.data);
    ws.onerror = error => console.error('WebSocket Error:', error);
    ws.onclose = () => setReadyState(ws.readyState);

    socket.current = ws;

    return () => {
      ws.close();
    };
  }, [url]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sendMessage = (data: any) => {
    if (socket.current && socket.current.readyState === WebSocket.OPEN) {
      socket.current.send(JSON.stringify(data));
    }
  };

  return { message, readyState, sendMessage, disconnect, socket: socket.current };
};

export default useWebSocket;
