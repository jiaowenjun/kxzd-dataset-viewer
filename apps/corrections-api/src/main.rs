use std::{net::SocketAddr, path::PathBuf, sync::Arc};

use kxzd_corrections_api::{router, CorrectionStore};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let address: SocketAddr = std::env::var("KXZD_CORRECTIONS_BIND")
        .unwrap_or_else(|_| "127.0.0.1:39315".into())
        .parse()?;
    let data_path = std::env::var_os("KXZD_CORRECTIONS_DATA")
        .map(PathBuf::from)
        .ok_or("请设置 KXZD_CORRECTIONS_DATA 指向持久化 JSON 文件")?;
    let admin_token = std::env::var("KXZD_CORRECTIONS_ADMIN_TOKEN")
        .ok()
        .filter(|token| !token.is_empty());
    let store = Arc::new(CorrectionStore::load(data_path).map_err(std::io::Error::other)?);

    let listener = tokio::net::TcpListener::bind(address).await?;
    eprintln!(
        "KXZD corrections API listening on {}",
        listener.local_addr()?
    );
    if admin_token.is_none() {
        eprintln!("KXZD_CORRECTIONS_ADMIN_TOKEN is unset. Admin PATCH requests will be disabled.");
    }
    axum::serve(listener, router(store, admin_token))
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut signal) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            signal.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
      _ = ctrl_c => {},
      _ = terminate => {},
    }
}
