using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.IO;
using System.Diagnostics;

internal static class SandboxRunner {
    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfo {
        public int cb;
        public IntPtr reserved, desktop, title;
        public int x, y, width, height, charsX, charsY, fill, flags;
        public short show, reservedBytes;
        public IntPtr reserved2, stdIn, stdOut, stdErr;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupEx { public StartupInfo info; public IntPtr attributes; }
    [StructLayout(LayoutKind.Sequential)] struct Child { public IntPtr process, thread; public int processId, threadId; }
    [StructLayout(LayoutKind.Sequential)] struct Capabilities { public IntPtr sid, list; public int count, reserved; }
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimit {
        public long processTime, jobTime;
        public uint flags;
        public UIntPtr minimumWorkingSet, maximumWorkingSet;
        public uint processLimit;
        public UIntPtr affinity;
        public uint priorityClass, schedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] struct Counters { public ulong read, write, other, reads, writes, others; }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimit { public BasicLimit basic; public Counters io; public UIntPtr processMemory, jobMemory, peakProcess, peakJob; }

    [DllImport("userenv.dll", CharSet=CharSet.Unicode)] static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr caps,uint count,out IntPtr sid);
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)] static extern int GetAppContainerFolderPath(string sid,out IntPtr path);
    [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref StartupEx startup,out Child child);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int info,ref ExtendedLimit limits,uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr handle,out uint code);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetHandleInformation(IntPtr handle,out uint flags);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static void Require(bool success) { if(!success) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    static int Main(string[] args) {
        try {
            if (args.Length < 3) throw new ArgumentException("Expected sandbox path, executable, and command line.");
            return Run(Path.GetFullPath(args[0]), Path.GetFullPath(args[1]), args[2], args.Length > 3 ? args[3] : "");
        } catch(Exception error) {
            Console.Error.WriteLine("[sandbox] " + error.Message);
            return 253;
        }
    }

    static int Run(string staging,string executable,string arguments,string toolPath) {
        string name="DragonAgent.Command."+Guid.NewGuid().ToString("N");
        IntPtr sid=IntPtr.Zero, attributes=IntPtr.Zero, caps=IntPtr.Zero, job=IntPtr.Zero, env=IntPtr.Zero, jobList=IntPtr.Zero;
        Child child=new Child();
        bool initialized=false;
        string folder=null;
        try {
            Marshal.ThrowExceptionForHR(CreateAppContainerProfile(name,name,"DragonAgent command isolation",IntPtr.Zero,0,out sid));
            IntPtr profile;
            var identity=new SecurityIdentifier(sid);
            Marshal.ThrowExceptionForHR(GetAppContainerFolderPath(identity.Value,out profile));
            try { folder=Path.Combine(Marshal.PtrToStringUni(profile),"Temp","DragonWorkspace"); }
            finally { Marshal.FreeCoTaskMem(profile); }
            Directory.CreateDirectory(folder);
            bool copy=toolPath!="--stdio";
            if(copy)CopyTree(staging,folder);
            var security=new DirectoryInfo(folder).GetAccessControl();
            security.AddAccessRule(new FileSystemAccessRule(identity,FileSystemRights.Modify,
                InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
            new DirectoryInfo(folder).SetAccessControl(security);
            string windows=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            using (var label=Process.Start(new ProcessStartInfo(Path.Combine(windows,@"System32\icacls.exe"),
                "\""+folder+"\" /setintegritylevel (OI)(CI)L /T /Q"){CreateNoWindow=true,UseShellExecute=false,RedirectStandardOutput=true,RedirectStandardError=true})) {
                label.StandardOutput.ReadToEnd();
                string error=label.StandardError.ReadToEnd();
                label.WaitForExit();
                if(label.ExitCode!=0) throw new IOException("Unable to set workspace integrity: "+error);
            }
            IntPtr len=IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero,3,0,ref len);
            attributes=Marshal.AllocHGlobal(len);
            Require(InitializeProcThreadAttributeList(attributes,3,0,ref len));
            initialized=true;
            var policy=new Capabilities {sid=sid};
            caps=Marshal.AllocHGlobal(Marshal.SizeOf(policy));
            Marshal.StructureToPtr(policy,caps,false);
            Require(UpdateProcThreadAttribute(attributes,0,(IntPtr)0x00020009,caps,(IntPtr)Marshal.SizeOf(policy),IntPtr.Zero,IntPtr.Zero));

            job=CreateJobObject(IntPtr.Zero,null);
            Require(job!=IntPtr.Zero);
            var limit=new ExtendedLimit();
            limit.basic.flags=0x2000|0x8|0x200;
            limit.basic.processLimit=24;
            limit.jobMemory=(UIntPtr)2147483648UL;
            Require(SetInformationJobObject(job,9,ref limit,(uint)Marshal.SizeOf(limit)));
            jobList=Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(jobList,job);
            Require(UpdateProcThreadAttribute(attributes,0,(IntPtr)0x0002000D,jobList,(IntPtr)IntPtr.Size,IntPtr.Zero,IntPtr.Zero));

            var si=new StartupEx();
            si.info.cb=Marshal.SizeOf(si);
            si.info.flags=0x100;
            si.info.stdIn=GetStdHandle(-10);
            si.info.stdOut=GetStdHandle(-11);
            si.info.stdErr=GetStdHandle(-12);
            var handles=new System.Collections.Generic.List<IntPtr>();
            foreach(IntPtr handle in new[]{si.info.stdIn,si.info.stdOut,si.info.stdErr}) {
                uint flags;
                if(handle==IntPtr.Zero||!GetHandleInformation(handle,out flags)||handles.Contains(handle))continue;
                Require(SetHandleInformation(handle,1,1));
                handles.Add(handle);
            }
            if(handles.Count==0)throw new IOException("Sandbox command I/O was not initialized.");
            IntPtr inherited=Marshal.AllocHGlobal(IntPtr.Size*handles.Count);
            try {
                Marshal.Copy(handles.ToArray(),0,inherited,handles.Count);
                Require(UpdateProcThreadAttribute(attributes,0,(IntPtr)0x00020002,inherited,(IntPtr)(IntPtr.Size*handles.Count),IntPtr.Zero,IntPtr.Zero));
                si.attributes=attributes;
                string data=Path.GetDirectoryName(folder);
                var environment=new[]{"APPDATA="+data,"DRAGON_SANDBOX_WORKSPACE="+folder,"LOCALAPPDATA="+data,"PATH="+windows+@"\System32",
                    "SystemRoot="+windows,"TEMP="+data,"TMP="+data,"USERPROFILE="+data,"WINDIR="+windows};
                Array.Sort(environment,StringComparer.OrdinalIgnoreCase);
                env=Marshal.StringToHGlobalUni(String.Join("\0",environment)+"\0\0");
                Require(CreateProcess(executable,new StringBuilder("\""+executable+"\" "+arguments),IntPtr.Zero,IntPtr.Zero,true,
                    0x08000000|0x00080000|0x00000400|0x00000004,env,folder,ref si,out child));
                Require(ResumeThread(child.thread)!=UInt32.MaxValue);
                if(WaitForSingleObject(child.process,UInt32.MaxValue)!=0)throw new IOException("Sandbox command wait failed.");
                uint code; Require(GetExitCodeProcess(child.process,out code));
                CloseHandle(job); job=IntPtr.Zero;
                if(code==0 && copy) {
                    MirrorTree(folder,staging);
                }
                return unchecked((int)code);
            } finally { Marshal.FreeHGlobal(inherited); }
        } finally {
            if(job!=IntPtr.Zero)CloseHandle(job);
            if(child.thread!=IntPtr.Zero)CloseHandle(child.thread);
            if(child.process!=IntPtr.Zero)CloseHandle(child.process);
            if(initialized)DeleteProcThreadAttributeList(attributes);
            if(attributes!=IntPtr.Zero)Marshal.FreeHGlobal(attributes);
            if(caps!=IntPtr.Zero)Marshal.FreeHGlobal(caps);
            if(env!=IntPtr.Zero)Marshal.FreeHGlobal(env);
            if(jobList!=IntPtr.Zero)Marshal.FreeHGlobal(jobList);
            if(sid!=IntPtr.Zero) { FreeSid(sid); DeleteAppContainerProfile(name); }
        }
    }

    static void CopyTree(string source,string destination) {
        long bytes=0;
        int files=0;
        CopyTree(source,destination,ref bytes,ref files);
    }

    static void CopyTree(string source,string destination,ref long bytes,ref int files) {
        if((File.GetAttributes(source)&FileAttributes.ReparsePoint)!=0)throw new IOException("Reparse points are not allowed.");
        foreach(string item in Directory.EnumerateFileSystemEntries(source)) {
            var attributes=File.GetAttributes(item);
            if((attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("Reparse points are not allowed.");
            string target=Path.Combine(destination,Path.GetFileName(item));
            if(++files>20000)throw new IOException("Sandbox contains too many paths.");
            if((attributes&FileAttributes.Directory)!=0) { Directory.CreateDirectory(target); CopyTree(item,target,ref bytes,ref files); }
            else {
                long size=new FileInfo(item).Length;
                bytes+=size;
                if(size>64L*1024*1024 || bytes>512L*1024*1024)throw new IOException("Sandbox output exceeds the file size limit.");
                File.Copy(item,target,true);
            }
        }
    }

    static void MirrorTree(string source,string destination) {
        if((File.GetAttributes(destination)&FileAttributes.ReparsePoint)!=0)throw new IOException("Reparse points are not allowed.");
        foreach(string item in Directory.EnumerateFileSystemEntries(destination)) {
            var attributes=File.GetAttributes(item);
            if((attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("Reparse points are not allowed.");
            if((attributes&FileAttributes.Directory)!=0)Directory.Delete(item,true);
            else File.Delete(item);
        }
        CopyTree(source,destination);
    }
}
