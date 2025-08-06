import tornado.ioloop
import tornado.web
import tornado.websocket
import mss
from io import BytesIO
from PIL import Image
import pyautogui
import time
import json

zone = (0, 0, 100, 100)

class WebSocketHandler(tornado.websocket.WebSocketHandler):
    shrink = 32
    stream_on = False
    previous_screenshot = None  # Store previous screenshot data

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

    def stream_capture(self):
        if self.stream_on:
            self.send_ss()
            tornado.ioloop.IOLoop.current().call_later(0.05, self.stream_capture)

    def send_ss(self):
        img_bytes = self.screenshot_binary()
        if img_bytes and self.previous_screenshot != img_bytes:
            self.previous_screenshot = img_bytes
            self.write_message(img_bytes, binary=True)

    def screenshot_binary(self):
        x, y, w, h = zone
        with mss.mss() as sct:
            monitor = {"top": y, "left": x, "width": w, "height": h}
            try:
                sct_img = sct.grab(monitor)
                img = Image.frombytes("RGB", sct_img.size, sct_img.rgb)

                # Resize image for shrink ratio
                rw, rh = w, h
                if w < h:
                    rw = self.shrink
                    rh = int(h / w * self.shrink)
                else:
                    rw = int(w / h * self.shrink)
                    rh = self.shrink
                img = img.resize((rw, rh))

                # Compress to JPEG
                buffered = BytesIO()
                img.save(buffered, format="JPEG", quality=60)
                return buffered.getvalue()
            except Exception as e:
                print("Screenshot failed:", e)
                return None

app = tornado.web.Application([
    (r"/ws", WebSocketHandler),
])

if __name__ == "__main__":
    print("Starting WS...")
    app.listen(8888)
    tornado.ioloop.IOLoop.current().start()