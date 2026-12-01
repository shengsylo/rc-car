# 测试用：把 .ino 变成 .cpp（自己生成函数原型），不用 ctags 也能编译检查
import re, sys, os
src, outdir, name = sys.argv[1], sys.argv[2], sys.argv[3]
code = open(src, encoding='utf-8').read()
protos = []
for m in re.finditer(r'^([A-Za-z_][\w:<>\*\s&]*?)\s+\*?([A-Za-z_]\w*)\s*\(([^;{)]*)\)\s*\{', code, re.M):
    ret, fn, args = m.group(1).strip(), m.group(2), m.group(3)
    if ret in ('else', 'return', 'if', 'while', 'for', 'switch') or fn in ('if', 'while', 'for', 'switch'): continue
    if fn in ('setup', 'loop'): continue
    args = re.sub(r'\s*=\s*[^,]+', '', args)   # 去掉默认参数
    star = '' if ret.endswith('*') else '*' if re.search(r'\*\s*' + fn + r'\s*\(', m.group(0)) else ''
    protos.append(f'{ret} {star}{fn}({args});')
# 原型放在最后一个 #include / struct 之后的第一个函数前
first = re.search(r'^[A-Za-z_][\w:<>\*\s&]*?\s+\*?[A-Za-z_]\w*\s*\([^;{)]*\)\s*\{', code, re.M).start()
os.makedirs(outdir, exist_ok=True)
open(os.path.join(outdir, name + '.ino'), 'w').write('// test harness\n')
open(os.path.join(outdir, 'main.cpp'), 'w', encoding='utf-8').write('#include <Arduino.h>\n' + code[:first] + '\n' + '\n'.join(protos) + '\n' + code[first:])
print(len(protos), 'prototypes')
