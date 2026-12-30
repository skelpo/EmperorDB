//! The app of ../app in Rust, for comparison only: `app serve <where> <port>` on a database that the TypeScript program has
//! filled. One thread for requests and one for syncs, like the other. MEMORY and CLOCK as in ../app/server.ts.
mod app;
mod out;
mod shared;
mod table;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::{body::Incoming, header, server::conn::http1, service::service_fn, Request, Response};
use hyper_util::rt::TokioIo;
use std::{cell::RefCell, convert::Infallible, rc::Rc};
use twin::engine::OK;

fn token(r: &Request<Incoming>) -> Option<String> {
    let c = r.headers().get(header::COOKIE)?.to_str().ok()?;
    c.split(';').find_map(|p| p.trim().strip_prefix("skelpoSession=")).map(String::from)
}
async fn answer(a: Rc<RefCell<app::App>>, s: shared::Handle, r: Request<Incoming>) -> Result<Response<Full<Bytes>>, Infallible> {
    let (token, method, uri) = (token(&r), r.method().clone(), r.uri().clone());
    let body = if method == "GET" { Bytes::new() } else { r.into_body().collect().await.map(|b| b.to_bytes()).unwrap_or_default() };
    let (mut x, seen) = {
        let mut s = s.borrow_mut();
        let Some(e) = &mut s.e else { return Ok(Response::builder().status(503).body(Full::default()).unwrap()) };
        let x = unsafe { a.borrow_mut().handle(e, method.as_str(), uri.path(), uri.query().unwrap_or(""), token.as_deref(), &body) };
        (x, e.seen)
    };
    if shared::until(&s, seen).await != OK {
        x = app::Answer { status: 500, body: b"{\"error\":{\"code\":\"internalError\",\"message\":\"Internal server error\"}}".to_vec() };
    }
    Ok(Response::builder().status(x.status).header(header::CONTENT_TYPE, "application/json; charset=utf-8").body(Full::new(Bytes::from(x.body))).unwrap())
}
async fn serve(folder: String, port: u16) -> std::io::Result<()> {
    let memory: u32 = std::env::var("MEMORY").ok().and_then(|x| x.parse().ok()).unwrap_or(256);
    let mut e = unsafe { twin::store::open_store(&folder, memory * 64) };
    if e.status != OK { return Err(std::io::Error::other(format!("the database gives {}", e.status))) }
    let Some(a) = (unsafe { app::App::open(&mut e, std::env::var("CLOCK").ok()) }) else { return Err(std::io::Error::other("the tables are not there")) };
    let (a, s) = (Rc::new(RefCell::new(a)), shared::share(e));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let mut stop = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    println!("ready");
    loop {
        let stream = tokio::select! { x = listener.accept() => x?.0, _ = stop.recv() => break };
        let _ = stream.set_nodelay(true);
        let (a, s) = (a.clone(), s.clone());
        tokio::task::spawn_local(async move { let _ = http1::Builder::new().serve_connection(TokioIo::new(stream), service_fn(move |r| answer(a.clone(), s.clone(), r))).await; });
    }
    if shared::close(&s) != OK { return Err(std::io::Error::other("closing failed")) }
    Ok(())
}
fn main() -> std::io::Result<()> {
    let a: Vec<String> = std::env::args().collect();
    if a.len() != 4 || a[1] != "serve" { return Err(std::io::Error::other("app serve <where> <port>")) }
    let port = a[3].parse().map_err(std::io::Error::other)?;
    let run = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    tokio::task::LocalSet::new().block_on(&run, serve(a[2].clone(), port))
}
