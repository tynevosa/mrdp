import tornado.ioloop
import tornado.web
import tornado.websocket
import pyautogui
import base64
from io import BytesIO
import time
import json

zone = (0, 0, 100, 100)

class WebSocketHandler(tornado.websocket.WebSocketHandler):
    shrink = 32
    stream_on = False

    def open(self):
        print("WebSocket opened")

    def on_close(self):
        self.stream_on = False
        print("WebSocket closed")
    
    def check_origin(self, origin):
        print("Origin : ", origin)
        return True

    def on_message(self, message):
        data = json.loads(message)
        event = data['event'] if 'event' in data else None
        param = data['param'] if 'param' in data else None
        if event == "init":
            global zone
            self.shrink = param['shrink']
            zone = (tuple(map(int, param['zone'])))
            self.write_message(json.dumps({
                'event': "init",
                'param': pyautogui.size(),
            }))
        elif event == "click":
            pyautogui.click(param['x'], param['y'])
        elif event == "rclick":
            pyautogui.rightClick(param['x'], param['y'])
        elif event == "write":
            pyautogui.typewrite(param, interval=0.2)
        elif event == "key":
            pyautogui.press(param)
        elif event == "ctrl-key":
            pyautogui.hotkey('ctrl', param)
        elif event == "mouse":
            pyautogui.moveTo(param['x'], param['y'])
        elif event == "track":
            zone = (tuple(map(int, param)))
        elif event == "scroll":
            pyautogui.scroll(param['y'])
            time.sleep(0.2)
            self.send_ss()
        elif event == "capture":
            self.send_ss()
        elif event == "stream":
            self.stream_on = not self.stream_on
            if self.stream_on:
                self.stream_capture()

    def send_ss(self):
        self.write_message(json.dumps({
            'event': "capture",
            'param': self.screenshot(),
        }))

    def stream_capture(self):
        if self.stream_on:
            self.send_ss()
            tornado.ioloop.IOLoop.current().call_later(0.05, self.stream_capture)

    def screenshot(self):
        ss = pyautogui.screenshot(region=zone)
        x,y,w,h = zone
        rw, rh = w, h
        if w < h:
            rw = self.shrink
            rh = int(h / w * self.shrink)
        if w >= h:
            rw = int(w / h * self.shrink)
            rh = self.shrink
        ss = ss.resize((rw, rh))
        buffered = BytesIO()
        ss.save(buffered, format="PNG")
        base64_image = base64.b64encode(buffered.getvalue()).decode()
        return base64_image

app = tornado.web.Application([
    (r"/ws", WebSocketHandler),
])

if __name__ == "__main__":
    print("Starting WS...")
    app.listen(8888)
    tornado.ioloop.IOLoop.current().start()