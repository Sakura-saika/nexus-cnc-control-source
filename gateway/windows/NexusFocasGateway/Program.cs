using System;
using System.IO;
using System.ServiceProcess;
using System.Threading;

namespace Nexus.FocasGateway
{
    internal static class Program
    {
        private static int Main(string[] args)
        {
            string configPath = ReadOption(args, "--config") ?? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "gateway.json");
            bool consoleMode = HasOption(args, "--console") || Environment.UserInteractive;

            if (!consoleMode)
            {
                ServiceBase.Run(new GatewayWindowsService(configPath));
                return 0;
            }

            try
            {
                GatewayServer server = GatewayServer.Create(configPath);
                ManualResetEvent stop = new ManualResetEvent(false);
                Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs eventArgs)
                {
                    eventArgs.Cancel = true;
                    stop.Set();
                };

                server.Start();
                Console.WriteLine("Nexus FOCAS Gateway listening on " + server.ListenPrefix);
                Console.WriteLine("Press Ctrl+C to stop.");
                stop.WaitOne();
                server.Stop();
                return 0;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error.ToString());
                return 1;
            }
        }

        private static bool HasOption(string[] args, string option)
        {
            foreach (string item in args)
            {
                if (String.Equals(item, option, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        private static string ReadOption(string[] args, string option)
        {
            for (int index = 0; index + 1 < args.Length; index++)
            {
                if (String.Equals(args[index], option, StringComparison.OrdinalIgnoreCase)) return args[index + 1];
            }
            return null;
        }
    }

    internal sealed class GatewayWindowsService : ServiceBase
    {
        private readonly string configPath;
        private GatewayServer server;

        internal GatewayWindowsService(string configPath)
        {
            this.configPath = configPath;
            ServiceName = "NexusCncGateway";
            CanStop = true;
            AutoLog = true;
        }

        protected override void OnStart(string[] args)
        {
            server = GatewayServer.Create(configPath);
            server.Start();
        }

        protected override void OnStop()
        {
            if (server != null) server.Stop();
        }
    }
}
