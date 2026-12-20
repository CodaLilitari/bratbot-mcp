using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Bratbot;

// Reads on a worker. The UI owns each bitmap once the callback runs.
internal sealed class Bridge(bool demo, bool inSight, Control owner, Action<string, string, bool> state,
    Action<Bitmap, long, long> frame)
{
    private readonly Process child = new();
    private Task? reader;
    private bool closing;

    public void Open()
    {
        string? configured = Environment.GetEnvironmentVariable("BRATBOT_WORKDIR");
        string root = Path.GetFullPath(string.IsNullOrWhiteSpace(configured)
            ? Environment.CurrentDirectory : configured);
        string script = Path.Combine(root, "windows-bridge.mjs");
        if (!File.Exists(script)) throw new FileNotFoundException();
        child.StartInfo = new ProcessStartInfo("node.exe")
        {
            WorkingDirectory = root,
            ArgumentList = { script, demo ? "--demo" : inSight ? "--in-sight" : "--live" },
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8
        };
        if (!child.Start()) throw new InvalidOperationException();
        _ = child.StandardError.BaseStream.CopyToAsync(Stream.Null);
        reader = Task.Run(ReadAsync);
    }

    public void Send(string op)
    {
        try
        {
            child.StandardInput.WriteLine(JsonSerializer.Serialize(new { op }));
        }
        catch (Exception ex) when (ex is IOException or InvalidOperationException)
        {
            if (!closing) Disconnected();
        }
    }

    private void Disconnected() => state("closed", "Bridge disconnected. Reopen Bratbot to reconnect.", false);

    private async Task ReadAsync()
    {
        try
        {
            while (await child.StandardOutput.ReadLineAsync() is string line)
            {
                long received = Environment.TickCount64;
                using var json = JsonDocument.Parse(line);
                var msg = json.RootElement;
                switch (msg.GetProperty("kind").GetString())
                {
                    case "state":
                        string name = msg.GetProperty("state").GetString() ?? "closed";
                        string detail = msg.GetProperty("detail").GetString() ?? "";
                        bool canTurn = msg.GetProperty("canTurn").GetBoolean();
                        await owner.InvokeAsync(() => { if (!closing) state(name, detail, canTurn); });
                        break;
                    case "frame":
                        long seq = msg.GetProperty("sequence").GetInt64();
                        var encoded = msg.TryGetProperty("png", out var png) ? png : msg.GetProperty("jpeg");
                        using (var stream = new MemoryStream(encoded.GetBytesFromBase64()))
                        using (var image = Image.FromStream(stream, false, true))
                        {
                            Bitmap? copy = new(image);
                            try
                            {
                                await owner.InvokeAsync(() =>
                                {
                                    if (closing) return;
                                    frame(copy, seq, received);
                                    copy = null;
                                });
                            }
                            finally { copy?.Dispose(); }
                        }
                        break;
                }
            }
        }
        catch (Exception)
        {
            // Treat malformed events and pipe failures as a loss of control authority.
        }
        if (!owner.IsDisposed)
            await owner.InvokeAsync(() =>
            {
                if (closing) return;
                Disconnected();
                if (!child.HasExited) Send("close");
            });
    }

    public async Task<bool> ShutdownAsync()
    {
        closing = true;
        try
        {
            if (reader == null) return true;
            if (!child.HasExited)
            {
                Send("close");
                try { await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(12)).ConfigureAwait(false); }
                catch (TimeoutException)
                {
                    // Let a pending camera Start return its HA receipt. The
                    // bridge can then release only its own stream after exit.
                    if (!inSight && !demo) return false;
                    if (!child.HasExited) child.Kill(entireProcessTree: true);
                    await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(2));
                    return false;
                }
            }
            await reader.WaitAsync(TimeSpan.FromSeconds(2));
            return child.ExitCode == 0;
        }
        catch (Exception) { return false; }
        finally { child.Dispose(); }
    }
}
