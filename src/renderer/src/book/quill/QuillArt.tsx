import { useId } from 'react'
import './quill.css'

/**
 * 她的羽毛笔（美术规格 §2.5、§4；短片第 12–18 镜核心信物）：
 * 细长微弯的天然飞羽，羽尖素白、羽根晕开一点她的桃色，轮廓自带两处自然分叉；
 * 握笔处系着和她发间同一条深藏青丝带，配纤细的旧金笔箍与开缝金尖；
 * 笔尖悬着一滴温润的桃色墨（viewBox 底端正中 24, 236，与 WashRoom 落笔坐标严格对齐）。
 */
export function QuillArt({ className, inked = true }: { className?: string; inked?: boolean }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg className={className} viewBox="0 0 48 240" aria-hidden>
      <defs>
        <linearGradient id={`${id}-vane-right`} x1="0.18" y1="0.02" x2="0.78" y2="0.98">
          <stop offset="0" stopColor="#fffdf9" />
          <stop offset="0.48" stopColor="#fdf3ea" />
          <stop offset="0.82" stopColor="#f8ddd0" />
          <stop offset="1" stopColor="#f2c4b2" />
        </linearGradient>
        <linearGradient id={`${id}-vane-left`} x1="0.5" y1="0" x2="0.35" y2="1">
          <stop offset="0" stopColor="#fffefa" />
          <stop offset="0.6" stopColor="#faece2" />
          <stop offset="1" stopColor="#efc7b7" />
        </linearGradient>
        <linearGradient id={`${id}-glaze`} x1="0.1" y1="0.1" x2="0.95" y2="0.85">
          <stop offset="0" stopColor="#eabfb0" stopOpacity="0" />
          <stop offset="0.65" stopColor="#e3ab99" stopOpacity="0.28" />
          <stop offset="1" stopColor="#cfa7b6" stopOpacity="0.42" />
        </linearGradient>
        <linearGradient id={`${id}-nib`} x1="0" y1="0" x2="1" y2="0.15">
          <stop offset="0" stopColor="#9c7b40" />
          <stop offset="0.38" stopColor="#f2dcab" />
          <stop offset="0.65" stopColor="#d7b46d" />
          <stop offset="1" stopColor="#9f7d3e" />
        </linearGradient>
        <linearGradient id={`${id}-ribbon`} x1="0.15" y1="0" x2="0.85" y2="1">
          <stop offset="0" stopColor="#41486e" />
          <stop offset="0.55" stopColor="#2d3353" />
          <stop offset="1" stopColor="#20243d" />
        </linearGradient>
        <radialGradient id={`${id}-ink`} cx="0.38" cy="0.35" r="0.65">
          <stop offset="0" stopColor="#fbd0c2" />
          <stop offset="0.55" stopColor="#ea9c88" />
          <stop offset="1" stopColor="#c97463" />
        </radialGradient>
      </defs>

      {/* 笔尖墨晕（平时极淡，有新记忆或落笔时轻泛桃色微光） */}
      {inked && <circle className="quill-ink-aura" cx="24" cy="235" r="6.2" fill="#eea390" opacity="0.22" />}

      <g fill="none" stroke="#594850" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round">
        {/* 羽根处两缕细软绒羽 */}
        <path strokeWidth="0.85" opacity="0.72" d="M23.4 155 C 18.5 151, 15.2 146, 13.8 140" />
        <path strokeWidth="0.85" opacity="0.72" d="M24.6 156 C 29.8 152.5, 33.4 148, 35.4 142" />

        {/* 左侧窄外翈（迎风侧紧致流线，一处微裂） */}
        <path
          fill={`url(#${id}-vane-left)`}
          d="M28.6 6 C 22.4 18, 16.2 40, 13.8 65 C 15.8 67.2, 18.4 68.4, 19.6 69 C 16.4 70.2, 13.5 72, 12.9 75.5 C 11.6 98, 14.2 124, 19.2 145 C 20.8 151.5, 22.4 156.5, 23.8 160 C 23.1 124, 23.2 66, 28.6 6 Z"
        />

        {/* 右侧宽内翈（顺着弧度舒展，轮廓自带两处自然羽裂，不贴纯白补丁） */}
        <path
          fill={`url(#${id}-vane-right)`}
          d="M28.6 6 C 35.8 17, 41.2 36, 41.8 57 C 38.2 59.8, 34.4 61.5, 31.8 62.2 C 35.6 62.8, 39.2 64.2, 41.4 66.8 C 41.2 81, 39.6 94, 37.8 103 C 34.5 105, 31.2 106.2, 29.2 106.6 C 32.6 107.4, 35.6 108.8, 37.1 111.2 C 34.8 127, 30.8 143, 26.2 155.5 C 25.3 158, 24.5 159.5, 23.8 160 C 23.1 124, 23.2 66, 28.6 6 Z"
        />

        {/* 内翈柔彩晕染 */}
        <path
          fill={`url(#${id}-glaze)`}
          stroke="none"
          d="M28.2 12 C 34.2 26, 38.6 46, 38.8 68 C 38.4 96, 34.2 128, 26.2 153 L 23.9 158 C 23.3 120, 23.8 64, 28.2 12 Z"
        />

        {/* 细密羽枝纹理 */}
        <g stroke="#6b565e" strokeWidth="0.5" opacity="0.46">
          <path d="M26.9 26 Q 32.8 22.5, 36.8 18" />
          <path d="M25.8 42 Q 33.4 38, 39.2 32" />
          <path d="M24.9 58 Q 32.8 54, 39.6 47.5" />
          <path d="M24.2 76 Q 32.5 72, 39.4 66.5" />
          <path d="M23.8 92 Q 31.6 88.5, 37.8 82.5" />
          <path d="M23.7 110 Q 30.2 107, 35.5 102" />
          <path d="M23.8 126 Q 29.2 123, 33.4 118.5" />
          <path d="M24.0 141 Q 27.8 138.5, 30.8 134.5" />
          <path d="M26.4 33 Q 20.6 30, 17.2 25.5" />
          <path d="M25.2 50 Q 18.8 47, 15.0 42" />
          <path d="M24.1 82 Q 17.6 79, 13.8 74.5" />
          <path d="M23.7 100 Q 17.8 97, 14.4 92" />
          <path d="M23.7 118 Q 18.8 115, 16.0 110.5" />
          <path d="M23.9 135 Q 20.0 132.5, 17.8 128.5" />
        </g>

        {/* 左侧受光高光丝 */}
        <path stroke="#fffdf9" strokeWidth="1.35" opacity="0.78" d="M25.6 18 C 20.4 36, 16.6 56, 15.6 64" />
        <path stroke="#fffdf9" strokeWidth="1.2" opacity="0.68" d="M14.8 78 C 14.4 98, 16.4 118, 19.6 136" />

        {/* S 形自然微弯羽轴（Calamus & Rachis） */}
        <path stroke="#53424a" strokeWidth="1.25" d="M28.6 6 C 24.8 48, 22.4 106, 24 162" />
        <path stroke="#fffdf9" strokeWidth="0.55" opacity="0.75" d="M28.1 10 C 24.4 50, 22.1 106, 23.6 160" />

        {/* 旧金笔箍与修长金笔尖 */}
        <path fill="#d6b574" strokeWidth="0.85" d="M21.2 160.5 C 21.2 159, 26.8 159, 26.8 160.5 L 27.1 174.5 C 27.1 176, 20.9 176, 20.9 174.5 Z" />
        <path fill={`url(#${id}-nib)`} strokeWidth="0.95" d="M21.1 174.5 L 26.9 174.5 L 27.6 196 C 26.2 209, 24.9 222, 24 235.2 C 23.1 222, 21.8 209, 20.4 196 Z" />
        <path stroke="#53424a" strokeWidth="0.75" d="M24 201 L 24 232.5" />
        <path stroke="#fff8e3" strokeWidth="0.65" opacity="0.82" d="M22.3 177.5 L 22.0 195.5" />
        <circle cx="24" cy="199.5" r="1.2" fill="#53424a" stroke="none" />
      </g>

      {/* 她发间的同款深藏青丝带结：轻盈不对称垂带 */}
      <g fill={`url(#${id}-ribbon)`} stroke="#1d2138" strokeWidth="0.72" strokeLinecap="round" strokeLinejoin="round">
        {/* 绕笔箍一周 */}
        <path d="M20.5 166.2 C 22.2 165.1, 25.8 165.1, 27.5 166.2 L 27.5 170.8 C 25.8 171.9, 22.2 171.9, 20.5 170.8 Z" />
        {/* 左耳结与右耳结（左略高小、右略舒展） */}
        <path d="M22.8 168 C 15.2 161.2, 10.6 169.4, 21.6 170.2 Z" />
        <path d="M25.2 168.2 C 33.6 160.4, 38.6 170.2, 26.4 170.5 Z" />
        {/* 两条自然垂落的燕尾丝带 */}
        <path d="M22.4 170.4 C 19.6 177.5, 16.4 185.5, 14.6 193.5 L 16.8 192.2 L 18.2 194.8 C 19.8 186.8, 21.8 178.8, 23.6 171.2 Z" />
        <path d="M25.6 170.5 C 28.6 176.8, 31.8 183.8, 34.2 190.2 L 31.8 189.4 L 30.6 191.8 C 28.6 184.8, 26.8 177.8, 24.6 171.2 Z" />
        {/* 丝带结心 */}
        <ellipse cx="24" cy="168.6" rx="2.0" ry="1.75" fill="#3a4166" />
      </g>

      {/* 笔端凝住的一滴桃色水彩墨珠 */}
      {inked && (
        <path
          className="quill-ink"
          fill={`url(#${id}-ink)`}
          stroke="#7c3e34"
          strokeWidth="0.65"
          d="M24 231.2 C 26.1 233.5, 26.3 236.3, 24 237.8 C 21.7 236.3, 21.9 233.5, 24 231.2 Z"
        />
      )}
    </svg>
  )
}
