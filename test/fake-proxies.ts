/** Two small proxies with a login, and the page they are checked with. */
import { createServer as createHttp, type Server } from "node:http"
import { type AddressInfo, connect, createServer, type Socket } from "node:net"
import type { TestContext } from "node:test"

export const LOGIN = { username: "user", password: "p:a@ss/w%rd" }

async function listen(t: TestContext, server: Server | ReturnType<typeof createServer>) {
  const open = new Set<Socket>()
  server.on("connection", (socket: Socket) => {
    open.add(socket)
    socket.on("error", () => {}).on("close", () => open.delete(socket))
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  t.after(() => {
    for (const socket of open) socket.destroy()
    server.close()
  })
  return (server.address() as AddressInfo).port
}

/** Answers like Cloudflare's trace page. */
export async function tracePage(t: TestContext, body = "fl=1\nip=203.0.113.7\nloc=DE\n") {
  const port = await listen(t, createHttp((_req, res) => void res.end(body)))
  return `http://127.0.0.1:${port}/cdn-cgi/trace`
}

/** An HTTP proxy that tunnels; `status` is what it says to the right login. */
export async function httpProxy(t: TestContext, status = 200): Promise<number> {
  const server = createHttp()
  server.on("connect", (req, socket: Socket) => {
    socket.on("error", () => {})
    const login = Buffer.from(`${LOGIN.username}:${LOGIN.password}`).toString("base64")
    const allowed = req.headers["proxy-authorization"] === `Basic ${login}`
    const answer = allowed ? status : 407
    if (answer !== 200) return void socket.end(`HTTP/1.1 ${answer} No\r\n\r\n`)
    const [host, port] = req.url!.split(":")
    const target = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n")
      target.pipe(socket).pipe(target)
    })
    target.on("error", () => socket.destroy())
  })
  return listen(t, server)
}

/** Takes the connection and never says a word. */
export async function silentProxy(t: TestContext): Promise<number> {
  return listen(t, createServer())
}

/** A SOCKS5 proxy (RFC 1928, 1929) that takes the login above. */
export async function socksProxy(t: TestContext): Promise<number> {
  const server = createServer((socket) => {
    let step: "greeting" | "login" | "connect" = "greeting"
    const read = (data: Buffer): void => {
      if (step === "greeting") {
        step = "login"
        socket.write(Buffer.from([5, 2]))
      } else if (step === "login") {
        const nameEnd = 2 + data[1]!
        const username = data.subarray(2, nameEnd).toString()
        const password = data.subarray(nameEnd + 1, nameEnd + 1 + data[nameEnd]!).toString()
        const allowed = username === LOGIN.username && password === LOGIN.password
        step = "connect"
        socket.write(Buffer.from([1, allowed ? 0 : 1]))
      } else {
        socket.off("data", read)
        const named = data[3] === 3
        const hostEnd = named ? 5 + data[4]! : 8
        const host = named ? data.subarray(5, hostEnd).toString() : data.subarray(4, 8).join(".")
        const target = connect(data.readUInt16BE(hostEnd), host, () => {
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
          target.pipe(socket).pipe(target)
        })
        target.on("error", () => socket.destroy())
      }
    }
    socket.on("data", read)
  })
  return listen(t, server)
}
