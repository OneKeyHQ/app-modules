// Reuse the pinned x86Sim test harness and its SVC stop callback.
#define main upstream_frint_main
#include "frinttest.cpp"
#undef main
#include <cmath>
#include <iostream>

int main() {
    Env env;
    u32 word;
    while (std::cin >> std::hex >> word) env.code.push_back(word);
    if (env.code.empty() || env.code.size() > 128) return 1;
    const auto end = env.code.size() * 4;
    env.code.push_back(0xD4000001); // SVC after the Swift function returns.
    A64::UserConfig cfg;
    cfg.callbacks = &env;
    A64::Jit jit{cfg};
    env.jit = &jit;
    const auto align = std::stoull(std::getenv("ALIGN_PC"), nullptr, 16);
    const auto clamp = std::stoull(std::getenv("CLAMP_PC"), nullptr, 16);
    if (align >= end || clamp >= end || align == clamp) return 1;
    int count = 0;
    auto check = [&](u64 pc, std::array<double, 6> inputs, bool nearest, double expected) {
        for (size_t i = 0; i < inputs.size(); ++i) {
            jit.SetVector(i, {std::bit_cast<u64>(inputs[i]), 0});
        }
        jit.SetRegister(0, nearest);
        jit.SetRegister(30, end);
        jit.SetPC(pc);
        jit.Run();
        double result = std::bit_cast<double>(jit.GetVector(0)[0]);
        std::cout << ++count << " expected=" << expected << " translated=" << result << '\n';
        if (!std::isfinite(result) || std::abs(result - expected) > 0.001) std::exit(1);
    };
    // Inputs and expectations from NativeListScrollAlignmentTests.swift.
    check(align, {2328, 8, 400, 870, 0.5, 0}, false, 2555);
    check(align, {2328, 8, 400, 870, 0.25, 0}, false, 2437.5);
    check(align, {2328, 8, 400, 870, 0.5, -320}, true, 2640);
    check(align, {2008, 0, 2075.0 / 3, 1750, 0.5, 840}, false, 1697.166667);
    check(align, {2008, 8, 400, 68, 0.5, 0}, true, 1834);
    check(clamp, {-100, 400, 4000, 8, 12}, false, -8);
    check(clamp, {4500, 400, 4000, 8, 12}, false, 3612);
    check(clamp, {2555, 400, 4000, 8, 12}, false, 2555);
    check(clamp, {100, 400, 0, 8, 12}, false, -8);
    std::cout << count << " NativeList ARM64 cases passed\n";
}
