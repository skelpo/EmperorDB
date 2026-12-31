use emperordb_axum::{routes, Bucket};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [directory, name, port] = args.as_slice() else {
        return Err(std::io::Error::other("usage: demo DIRECTORY BUCKET PORT"));
    };
    #[cfg(feature = "embedded")]
    let bucket = Bucket::embedded(directory, name)?;
    #[cfg(not(feature = "embedded"))]
    let bucket = Bucket::new(directory, name, 4)?;
    let app = axum::Router::new().nest("/items", routes(bucket));
    let listener = tokio::net::TcpListener::bind(format!("127.0.0.1:{port}")).await?;
    axum::serve(listener, app).await
}
