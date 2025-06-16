import { useState, useEffect, useRef } from 'react';

const useWebSocket = (url: string) => {
  const [message, setMessage] = useState<string | null>(null);
  const [readyState, setReadyState] = useState<number>(WebSocket.CONNECTING);
  const socket = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!url) return;

    const ws = new WebSocket(url);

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

  return { message, readyState, sendMessage };
};

export default useWebSocket;
