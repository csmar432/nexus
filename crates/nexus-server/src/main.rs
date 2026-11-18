#[tokio::main]
async fn main() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "nexus_server=info,nexus_gateway=info,nexus_mesh=info".into()),
        )
        .try_init();

    if let Err(err) = nexus_server::cli::run_from_env().await {
        eprintln!("错误: {}", err.message);
        if let Some(hint) = &err.hint {
            eprintln!("提示: {hint}");
        }
        std::process::exit(1);
    }
}
