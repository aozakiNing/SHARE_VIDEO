// Original two-tone woodland masks. Only numeric member IDs enter the SVG.
const colors = [
  ['#783448','#e95e41','#ffab54','#ffe59b'],
  ['#194878','#2a93cb','#6aebdf','#cffdff'],
  ['#453067','#9353ac','#f59fcd','#ffedc6'],
  ['#10505b','#1e8c84','#8fd49e','#f8eea2'],
  ['#442a60','#5860bf','#91abff','#ffe6bd']
]

function animal(n) {
  const faces = [
    // Fox
    `<path fill="var(--lit)" d="M80 78 54 89 22 42 28 102 18 122 38 119 29 130 62 138 80 154Z"/>
    <path fill="var(--deep)" d="M22 42 52 86 40 112 31 89 33 101Z"/>
    <path fill="var(--mid)" d="M30 65 46 87 35 96Z"/>
    <path fill="var(--mid)" d="M80 77 56 83 22 117 57 106 80 148Z"/>
    <path fill="var(--pale)" d="M35 120 64 115 80 149 76 151 55 135 38 130 46 127Z"/>
    <path fill="var(--deep)" d="M50 103 67 111 72 121 61 115Z"/>
    <path fill="var(--pale)" d="M55 108 66 112 68 115Z"/>
    <path d="M80 152 72 142 80 143ZM80 126 76 115 80 99Z"/>`,
    // Owl
    `<path fill="var(--deep)" d="M80 73Q61 68 49 82L20 60 32 103Q21 142 80 161Z"/>
    <path fill="var(--lit)" d="M80 91 43 80 24 67 44 102 33 129 58 143 52 132 80 158Z"/>
    <path fill="var(--pale)" d="M80 102 34 80 47 100Q28 122 58 130L80 140Z"/>
    <circle cx="57" cy="112" r="16" fill="var(--deep)"/>
    <circle cx="59" cy="113" r="10" fill="var(--lit)"/>
    <circle cx="61" cy="113" r="6"/>
    <circle cx="58" cy="110" r="2.5" fill="white"/>
    <path fill="var(--mid)" d="m22 62 58 34v17L47 95Z"/>
    <path fill="var(--deep)" d="M80 115 51 95 80 104Z"/>
    <path d="M80 147 73 126 80 120Z"/>`,
    // Stag
    `<path fill="var(--pale)" d="M65 98Q61 76 42 71L25 65 10 42 29 60 38 61 26 45 23 22 32 43 45 57 44 39 56 20 50 43 54 62 68 78Z"/>
    <path fill="var(--mid)" d="M80 73 64 79 49 99 60 131 72 155 80 158Z"/>
    <path fill="var(--lit)" d="M80 77 63 89 66 117 80 137Z"/>
    <path fill="var(--pale)" d="M57 96Q33 75 15 81 31 109 54 107L80 159 67 122Z"/>
    <path fill="var(--deep)" d="M53 101 27 86 44 102ZM53 106 68 112 70 123 60 117Z"/>
    <path fill="var(--pale)" d="m58 110 9 4v3Z"/>
    <path d="M80 158 71 147 80 148Z"/>`,
    // Bear
    `<circle fill="var(--deep)" cx="43" cy="78" r="20"/>
    <circle fill="var(--mid)" cx="43" cy="78" r="14"/>
    <path fill="var(--lit)" d="M80 65 57 70 35 95 29 126 49 145 80 155Z"/>
    <path fill="var(--mid)" d="M80 69 43 91 35 127 59 142 80 123Z"/>
    <path fill="var(--deep)" d="M38 109 52 96 72 112 52 125Z"/>
    <path fill="var(--pale)" d="M47 106 66 110 56 114Z"/>
    <path fill="var(--pale)" d="M80 104 55 134 60 147 80 156Z"/>
    <path d="M80 142 68 129 80 127ZM80 150 65 144 80 146Z"/>`,
    // Lynx
    `<path fill="var(--lit)" d="M80 78 64 76 28 45 37 92 25 107 33 107 20 120 40 118 34 126 80 153Z"/>
    <path fill="var(--deep)" d="M26 30 34 53 52 78 39 90Z"/>
    <path fill="var(--mid)" d="M80 80 56 80 31 111 65 118 80 138Z"/>
    <path fill="var(--pale)" d="M26 118 60 115 80 138 80 151 52 137 58 135Z"/>
    <path d="M42 99 67 109 72 120 52 113Z"/>
    <path fill="var(--pale)" d="M50 105 66 111 67 115 56 112Z"/>
    <path d="M80 140 71 133 80 132ZM80 146 63 143 80 142Z"/>`
  ]
  return faces[n]
}

export function portrait(id) {
  const n = (id-1)%colors.length
  const [deep,mid,lit,pale] = colors[n]
  const stars = Array.from({length:28},(_,i)=>
    '<circle cx="'+(i*71%160)+'" cy="'+(i*i*7%110)+'" r="'+(i%3+1)/4+'"/>').join('')
  return `<svg viewBox="0 0 160 190" aria-hidden="true" style="--deep:${deep};--mid:${mid};--lit:${lit};--pale:${pale}">
    <defs>
      <linearGradient id="h${id}" x2="0" y2="1"><stop stop-color="${deep}"/><stop offset=".64" stop-color="${mid}"/><stop offset="1" stop-color="${lit}"/></linearGradient>
      <g id="half${id}">${animal(n)}</g>
    </defs>
    <path fill="url(#h${id})" d="M0 0h160v190H0Z"/>
    <g fill="${pale}">${stars}<circle cx="80" cy="90" r="51" opacity=".38"/></g>
    <g stroke="${pale}" stroke-width=".8" opacity=".88" fill="none">
      <circle cx="80" cy="90" r="58"/><path d="M80 12 146 90 80 161 14 90Z"/>
    </g>
    <path fill="${pale}" d="M80 13 82 28 91 31 82 33 80 46 78 33 69 31 78 28Z"/>
    <path fill="${deep}" d="M0 87 28 125 36 121 74 155 131 111 138 115 160 96V190H0Z"/>
    <path d="M0 121 23 138 53 152 59 138 101 137 119 161 144 132 160 127V190H0Z"/>
    <path fill="${mid}" d="M8 190 30 160 64 138 80 176 103 136 125 156 156 190Z"/>
    <path d="M8 151 61 164 80 178 114 158 152 151 129 177 153 190H10L35 175Z"/>
    <path fill="${lit}" d="M13 156 62 167 80 180 120 160 145 156 80 189Z"/>
    <use href="#half${id}"/><use href="#half${id}" transform="translate(160) scale(-1 1)"/>
    <path fill="${pale}" d="M80 78 85 91 80 102 75 91ZM80 161 86 170 80 179 74 170Z"/>
  </svg>`
}
