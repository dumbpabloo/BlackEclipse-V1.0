import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.address.*;
import java.io.*;
import java.util.*;

public class DecompileTargets extends GhidraScript {
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String inPath = args[0];
        String outPath = args[1];
        BufferedReader br = new BufferedReader(new InputStreamReader(new FileInputStream(inPath), "UTF-8"));
        PrintWriter out = new PrintWriter(new OutputStreamWriter(new FileOutputStream(outPath), "UTF-8"));
        DecompInterface di = new DecompInterface();
        di.toggleCCode(true);
        di.toggleSyntaxTree(false);
        di.setSimplificationStyle("decompile");
        di.openProgram(currentProgram);
        FunctionManager fm = currentProgram.getFunctionManager();
        String line;
        int n = 0, ok = 0;
        while ((line = br.readLine()) != null) {
            String[] p = line.split("\t");
            if (p.length < 2) continue;
            long off = Long.parseLong(p[0], 16);
            Address a = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(off);
            Function f = fm.getFunctionAt(a);
            if (f == null) f = fm.getFunctionContaining(a);
            out.println("############################################################");
            out.println("### ENTRY " + Long.toHexString(off) + " " + (f == null ? "NO_FUNCTION" : f.getName()) + " " + line);
            n++;
            if (f == null) { out.println("/* no function at address */"); continue; }
            DecompileResults res = di.decompileFunction(f, 120, monitor);
            if (res != null && res.decompileCompleted()) {
                out.println(res.getDecompiledFunction().getC());
                ok++;
            } else {
                out.println("/* decompile failed: " + (res == null ? "null" : res.getErrorMessage()) + " */");
            }
        }
        br.close();
        out.println("### DONE functions=" + n + " decompiled=" + ok);
        out.close();
        di.dispose();
        println("DecompileTargets wrote " + outPath + " functions=" + n + " decompiled=" + ok);
    }
}
